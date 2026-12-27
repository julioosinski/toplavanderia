import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-machine-control-secret, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const getErrorMessage = (error: unknown) => {
  return error instanceof Error ? error.message : "Unexpected error";
};

const getAuthorizedUser = async (req: Request, supabase: SupabaseClient) => {
  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!token) return null;
  const { data: { user } } = await supabase.auth.getUser(token);
  return user ?? null;
};

const userCanControlMachine = async (
  supabase: SupabaseClient,
  userId: string,
  laundryId: string | null,
) => {
  const { data: roles } = await supabase
    .from("user_roles")
    .select("role, laundry_id")
    .eq("user_id", userId);
  if (!roles) return false;
  return roles.some((r: { role: string; laundry_id: string | null }) =>
    r.role === "super_admin" ||
    ((r.role === "admin" || r.role === "operator") && laundryId !== null && r.laundry_id === laundryId)
  );
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const secret = Deno.env.get("MACHINE_CONTROL_SECRET");
    const hasSecret = !!secret && req.headers.get("x-machine-control-secret") === secret;
    const callingUser = hasSecret ? null : await getAuthorizedUser(req, supabase);
    if (!hasSecret && !callingUser) {
      return new Response(
        JSON.stringify({ error: "Machine control unauthorized" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { machine_id, status } = await req.json();

    if (!machine_id || !status) {
      return new Response(
        JSON.stringify({ error: "machine_id and status are required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Only allow safe transitions
    const allowedStatuses = ["running", "available"];
    if (!allowedStatuses.includes(status)) {
      return new Response(
        JSON.stringify({ error: `Status '${status}' not allowed via this endpoint` }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Validate transition: only available → running or running → available
    const { data: machine, error: fetchErr } = await supabase
      .from("machines")
      .select("id, status, esp32_id, relay_pin, laundry_id")
      .eq("id", machine_id)
      .single();

    if (fetchErr || !machine) {
      return new Response(
        JSON.stringify({ error: "Machine not found" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // For JWT-only callers, require admin/operator role for THIS machine's laundry
    if (!hasSecret && callingUser) {
      const allowed = await userCanControlMachine(supabase, callingUser.id, machine.laundry_id as string | null);
      if (!allowed) {
        return new Response(
          JSON.stringify({ error: "Insufficient role for this laundry" }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    // Manutenção só sai pelo painel autenticado — totem/ESP/cron não podem desfazer.
    if (machine.status === "maintenance") {
      return new Response(
        JSON.stringify({ error: "Machine is in maintenance", machine_id, status: "maintenance" }),
        { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Idempotente: totem pode reenviar "running" se já estiver em ciclo (evita 409 e toast falso de "RLS")
    if (status === "running" && machine.status !== "available" && machine.status !== "running") {
      return new Response(
        JSON.stringify({ error: `Cannot transition from '${machine.status}' to 'running'` }),
        { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    if (status === "available" && machine.status === "available") {
      return new Response(
        JSON.stringify({ success: true, machine_id, status, noop: true }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    if (status === "running" && machine.status === "running") {
      const now = new Date().toISOString();
      const { error: touchErr } = await supabase
        .from("machines")
        .update({ updated_at: now })
        .eq("id", machine_id);
      if (touchErr) {
        return new Response(
          JSON.stringify({ error: touchErr.message }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({ success: true, machine_id, status, noop: true }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const now = new Date().toISOString();
    const { error: updateErr } = await supabase
      .from("machines")
      .update({ status, updated_at: now })
      .eq("id", machine_id);

    if (updateErr) {
      return new Response(
        JSON.stringify({ error: updateErr.message }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({ success: true, machine_id, status }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (e: unknown) {
    return new Response(
      JSON.stringify({ error: getErrorMessage(e) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
