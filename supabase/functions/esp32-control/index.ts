import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-machine-control-secret',
};

interface ESP32ControlRequest {
  esp32_id: string;
  relay_pin?: number;
  action: 'on' | 'off' | 'credito';
  machine_id: string;
  transaction_id?: string;
  payload?: Record<string, unknown>;
}

interface MachineControlConfig {
  cycle_time_minutes?: number | null;
  metadata?: Record<string, unknown> | null;
  type?: string | null;
  device_profile?: string | null;
}

/** OFF agendado chega ~no fim do próprio ciclo; ON criado depois disso indica ciclo novo. */
const STALE_OFF_TOLERANCE_MINUTES = 1;

const isForcedOff = (payload: Record<string, unknown> | undefined) => {
  if (!payload) return false;
  return payload.force === true
    || payload.force === 'true'
    || payload.remote_stop === true
    || payload.admin_stop === true;
};

const isTimedSessionMachine = (machine: { type?: string | null; device_profile?: string | null } | null) => {
  if (!machine) return false;
  return machine.type === 'massage' || machine.device_profile === 'timed_session';
};

const getErrorMessage = (error: unknown) => {
  return error instanceof Error ? error.message : 'Erro inesperado';
};

const isAuthenticatedUser = async (req: Request, supabase: SupabaseClient) => {
  const token = req.headers.get('Authorization')?.replace('Bearer ', '');
  if (!token) return false;

  const { data: { user } } = await supabase.auth.getUser(token);
  return Boolean(user);
};

const isMachineControlAuthorized = async (req: Request, supabase: SupabaseClient) => {
  const secret = Deno.env.get('MACHINE_CONTROL_SECRET');
  if (!secret) return true;

  return req.headers.get('x-machine-control-secret') === secret ||
    await isAuthenticatedUser(req, supabase);
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    if (!await isMachineControlAuthorized(req, supabase)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Controle de máquina não autorizado' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 401 }
      );
    }

    const { esp32_id, relay_pin, action, machine_id, transaction_id, payload } = await req.json() as ESP32ControlRequest;

    if (!esp32_id || !machine_id || !action) {
      return new Response(
        JSON.stringify({ success: false, error: 'esp32_id, machine_id e action são obrigatórios' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400 }
      );
    }

    const resolvedRelayPin = action === 'credito' ? (relay_pin ?? 0) : (relay_pin ?? 1);
    const resolvedPayload: Record<string, unknown> = { ...(payload ?? {}) };

    if (action === 'off') {
      const { data: machineForOff } = await supabase
        .from('machines')
        .select('type, device_profile, cycle_time_minutes')
        .eq('id', machine_id)
        .maybeSingle<Pick<MachineControlConfig, 'type' | 'device_profile' | 'cycle_time_minutes'>>();

      // OFF agendado (totem/painel, sem force) de um ciclo antigo: se o ciclo foi parado e a
      // máquina liberada de novo, um ON mais novo existe e o OFF encerraria o ciclo do novo cliente.
      if (!isForcedOff(resolvedPayload) && !isTimedSessionMachine(machineForOff)) {
        const cycleMinutes = machineForOff?.cycle_time_minutes && machineForOff.cycle_time_minutes > 0
          ? machineForOff.cycle_time_minutes
          : 40;
        const newerOnSince = new Date(
          Date.now() - Math.max(cycleMinutes - STALE_OFF_TOLERANCE_MINUTES, 1) * 60_000
        ).toISOString();
        const { data: newerOn, error: newerOnErr } = await supabase
          .from('pending_commands')
          .select('id')
          .eq('machine_id', machine_id)
          .eq('action', 'on')
          .in('status', ['pending', 'processing', 'completed'])
          .gt('created_at', newerOnSince)
          .limit(1)
          .maybeSingle();

        if (newerOnErr) {
          console.warn('⚠️ Falha ao verificar ON recente antes do OFF:', newerOnErr.message);
        } else if (newerOn) {
          console.warn(
            `⛔ OFF ignorado para ${machine_id}: ON ${newerOn.id} mais recente (ciclo novo em andamento)`
          );
          return new Response(
            JSON.stringify({
              success: false,
              skipped: true,
              error: 'OFF ignorado: a máquina iniciou um ciclo mais recente',
            }),
            { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 409 }
          );
        }
      }

      // Poltrona/timed_session: OFF remoto só com force (evita Android/auto-status matar a sessão).
      if (isTimedSessionMachine(machineForOff) && !isForcedOff(resolvedPayload)) {
        console.warn(
          `⛔ OFF bloqueado para timed_session/massage (${machine_id}) sem force — firmware controla o tempo`
        );
        return new Response(
          JSON.stringify({
            success: true,
            skipped: true,
            message: 'OFF ignorado: poltrona/timed_session controla o ciclo no firmware',
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
        );
      }
    }

    // Enriquecer payload com config dinâmica da máquina (tempo + volumes) para firmwares timed_session.
    if (action === 'on') {
      const { data: machineData, error: machineError } = await supabase
        .from('machines')
        .select('cycle_time_minutes, metadata, type, device_profile')
        .eq('id', machine_id)
        .maybeSingle<MachineControlConfig>();

      if (machineError) {
        console.warn('⚠️ Falha ao carregar config da máquina para payload dinâmico:', machineError.message);
      } else if (machineData) {
        const cycleMinutes = typeof machineData.cycle_time_minutes === 'number'
          ? machineData.cycle_time_minutes
          : null;
        // timed_session: sempre usa o tempo cadastrado no banco (evita cache curto do totem).
        if (cycleMinutes && cycleMinutes > 0) {
          if (isTimedSessionMachine(machineData) || !('cycle_time_minutes' in resolvedPayload)) {
            resolvedPayload.cycle_time_minutes = cycleMinutes;
          }
        }

        const metadata = machineData.metadata ?? {};
        const audioKeys = [
          'volume_audio_001',
          'volume_audio_002',
          'volume_audio_003',
          'volume_audio_004',
          'volume_audio_005',
          'volume_audio_006',
          'volume_audio_007',
        ] as const;
        const audioVolumes: Record<string, number> = {};
        for (const key of audioKeys) {
          const raw = metadata[key];
          const value = typeof raw === 'number' ? raw : Number(raw);
          if (Number.isFinite(value)) {
            audioVolumes[key] = Math.max(0, Math.min(30, Math.round(value)));
          }
        }
        if (Object.keys(audioVolumes).length > 0 && !('audio_volumes' in resolvedPayload)) {
          resolvedPayload.audio_volumes = audioVolumes;
        }
      }

      // Cancela OFF pending e processing — OFF já claimed ainda matava a poltrona.
      const { data: cancelledCount, error: cancelErr } = await supabase.rpc(
        'cancel_stale_off_commands',
        { _esp32_id: esp32_id, _relay_pin: resolvedRelayPin }
      );
      if (cancelErr) {
        console.warn('⚠️ Falha ao cancelar OFF pendente/processing:', cancelErr.message);
      } else if (cancelledCount && Number(cancelledCount) > 0) {
        console.log(`🧹 Cancelados ${cancelledCount} comando(s) OFF antes do ON`);
      }
    }

    console.log(`🎮 Controle ESP32: ${esp32_id} relay ${resolvedRelayPin} → ${action}`);

    // A retentativa do totem deve reutilizar o mesmo comando. Criar outro ON/crédito
    // para a mesma transação pode pulsar a lavadora duas vezes ou reiniciar a poltrona.
    if (transaction_id) {
      const { data: existingCommand, error: existingError } = await supabase
        .from('pending_commands')
        .select('id, status')
        .eq('esp32_id', esp32_id)
        .eq('transaction_id', transaction_id)
        .eq('action', action)
        .in('status', ['pending', 'processing', 'completed'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existingError) {
        console.warn('⚠️ Falha ao verificar comando idempotente:', existingError.message);
      } else if (existingCommand) {
        console.log(
          `♻️ Comando já existe para TX ${transaction_id}: ${existingCommand.id} (${existingCommand.status})`
        );
        return new Response(
          JSON.stringify({
            success: true,
            queued: existingCommand.status !== 'completed',
            already_exists: true,
            command_id: existingCommand.id,
            command_status: existingCommand.status,
            message: 'Comando existente reutilizado; nenhuma segunda liberação foi criada.',
          }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // Inserir comando na fila - o ESP32 vai buscar via polling
    const { data, error } = await supabase.from('pending_commands').insert({
      esp32_id,
      relay_pin: resolvedRelayPin,
      action,
      machine_id,
      transaction_id,
      payload: resolvedPayload,
      status: 'pending'
    }).select().single();

    if (error) {
      console.error('❌ Erro ao inserir comando:', error);
      return new Response(
        JSON.stringify({ success: false, error: error.message }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500 }
      );
    }

    console.log(`✅ Comando enfileirado: ${data.id} - ESP32 vai executar em até 5s`);

    // Registrar no audit log sem derrubar o fluxo principal caso o log falhe.
    const { error: auditError } = await supabase.from('audit_logs').insert({
      action: 'ESP32_CONTROL_QUEUED',
      table_name: 'pending_commands',
      record_id: data.id,
      new_values: { esp32_id, relay_pin, action, transaction_id, command_id: data.id }
    });
    if (auditError) {
      console.warn('⚠️ Falha ao registrar audit log (comando mantido na fila):', auditError.message);
    }

    return new Response(
      JSON.stringify({ 
        success: true, 
        queued: true, 
        command_id: data.id,
        message: 'Comando enfileirado. ESP32 executará em até 5 segundos.' 
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error: unknown) {
    console.error('❌ Erro no edge function:', error);
    return new Response(
      JSON.stringify({ success: false, error: getErrorMessage(error) }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500 }
    );
  }
});
