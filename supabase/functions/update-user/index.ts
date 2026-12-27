import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.38.4'
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.38.4';
import { z } from 'https://esm.sh/zod@3.23.8'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
}

const APP_ROLES = ['super_admin', 'admin', 'manager', 'operator', 'user', 'totem_device'] as const
type AppRole = (typeof APP_ROLES)[number]

const RELEASE_PERMISSION_ROLES: readonly AppRole[] = ['manager', 'operator']

const CREATABLE_ROLES: Record<'admin' | 'manager', readonly AppRole[]> = {
  admin: ['manager', 'operator', 'user', 'totem_device'],
  manager: ['operator'],
}

const updateUserSchema = z
  .object({
    user_role_id: z.string().uuid(),
    preview: z.literal(true).optional(),
    role: z.enum(APP_ROLES).optional(),
    laundry_id: z.string().uuid().nullable().optional(),
    full_name: z.string().trim().max(120).optional(),
    password: z.string().min(6).max(72).optional(),
    can_release: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.preview) return
    if (!data.role && !data.laundry_id && data.full_name === undefined && !data.password && data.can_release === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Nenhum campo para atualizar' })
    }
  })

interface CallerRole {
  role: AppRole
  laundry_id: string | null
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

const getErrorMessage = (error: unknown) => {
  return error instanceof Error ? error.message : 'Erro inesperado'
}

async function callerCanManageTarget(
  admin: SupabaseClient,
  callerId: string,
  targetUserId: string,
  targetRole: AppRole,
  laundryId: string | null,
  isSuperAdmin: boolean,
  grantedAs: 'super_admin' | 'admin' | 'manager',
): Promise<boolean> {
  if (targetUserId === callerId) return false
  if (isSuperAdmin) return true

  if (grantedAs === 'admin' || grantedAs === 'manager') {
    if (!CREATABLE_ROLES[grantedAs].includes(targetRole)) return false
  }

  const { data, error } = await admin.rpc('can_manage_user_role', {
    _actor: callerId,
    _target_user: targetUserId,
    _target_role: targetRole,
    _laundry_id: laundryId,
  })

  if (error) {
    console.error('can_manage_user_role RPC failed:', error)
    return false
  }
  return data === true
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Método não permitido' }, 405)
  }

  try {
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } },
    )

    const token = req.headers.get('Authorization')?.replace('Bearer ', '')
    if (!token) return jsonResponse({ error: 'Não autorizado' }, 401)

    const { data: { user: caller }, error: userError } = await supabaseAdmin.auth.getUser(token)
    if (userError || !caller) return jsonResponse({ error: 'Não autorizado' }, 401)

    const parsed = updateUserSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos' }, 400)
    }
    const body = parsed.data

    const { data: rolesData, error: roleError } = await supabaseAdmin
      .from('user_roles')
      .select('role, laundry_id')
      .eq('user_id', caller.id)
      .returns<CallerRole[]>()

    if (roleError || !rolesData?.length) {
      return jsonResponse({ error: 'Usuário sem permissões' }, 403)
    }

    const isSuperAdmin = rolesData.some((r) => r.role === 'super_admin')

    const { data: roleRow, error: fetchRoleError } = await supabaseAdmin
      .from('user_roles')
      .select('id, user_id, role, laundry_id')
      .eq('id', body.user_role_id)
      .maybeSingle()

    if (fetchRoleError) throw fetchRoleError
    if (!roleRow) return jsonResponse({ error: 'Vínculo de perfil não encontrado' }, 404)

    let grantedAs: 'super_admin' | 'admin' | 'manager' = 'super_admin'
    if (!isSuperAdmin) {
      if (!roleRow.laundry_id) {
        return jsonResponse({ error: 'Sem permissão para editar este perfil' }, 403)
      }
      const scopedRole =
        rolesData.find((r) => r.role === 'admin' && r.laundry_id === roleRow.laundry_id) ??
        rolesData.find((r) => r.role === 'manager' && r.laundry_id === roleRow.laundry_id)
      if (!scopedRole) {
        return jsonResponse({ error: 'Sem permissão para editar usuários desta lavanderia' }, 403)
      }
      grantedAs = scopedRole.role as 'admin' | 'manager'
    }

    const canPreview = await callerCanManageTarget(
      supabaseAdmin,
      caller.id,
      roleRow.user_id,
      roleRow.role as AppRole,
      roleRow.laundry_id,
      isSuperAdmin,
      grantedAs,
    )
    if (!canPreview) {
      return jsonResponse({ error: 'Sem permissão para visualizar este perfil' }, 403)
    }

    const { data: authPreview } = await supabaseAdmin.auth.admin.getUserById(roleRow.user_id)
    const email = authPreview.user?.email ?? null

    if (body.preview) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('full_name')
        .eq('user_id', roleRow.user_id)
        .maybeSingle()

      let canRelease: boolean | null = null
      if (roleRow.laundry_id && RELEASE_PERMISSION_ROLES.includes(roleRow.role as AppRole)) {
        const { data: perm } = await supabaseAdmin
          .from('operator_release_permissions')
          .select('can_release')
          .eq('user_id', roleRow.user_id)
          .eq('laundry_id', roleRow.laundry_id)
          .maybeSingle()
        canRelease = perm?.can_release ?? false
      }

      return jsonResponse({
        success: true,
        preview: {
          user_role_id: roleRow.id,
          user_id: roleRow.user_id,
          email,
          full_name: profile?.full_name ?? null,
          role: roleRow.role,
          laundry_id: roleRow.laundry_id,
          can_release: canRelease,
        },
      })
    }

    const nextRole = (body.role ?? roleRow.role) as AppRole

    if (!isSuperAdmin) {
      const forbidden: AppRole[] = ['super_admin', 'admin']
      if (forbidden.includes(nextRole)) {
        return jsonResponse({ error: 'Você não pode atribuir esta função' }, 403)
      }
      if (!CREATABLE_ROLES[grantedAs as 'admin' | 'manager'].includes(nextRole)) {
        const message =
          grantedAs === 'manager'
            ? 'Gerente só pode atribuir a função de operador'
            : 'Dono da lavanderia não pode atribuir esta função'
        return jsonResponse({ error: message }, 403)
      }
      if (body.laundry_id !== undefined && body.laundry_id !== roleRow.laundry_id) {
        return jsonResponse({ error: 'Apenas o administrador da plataforma pode trocar a lavanderia' }, 403)
      }
    }

    let nextLaundryId: string | null = roleRow.laundry_id
    if (isSuperAdmin && body.laundry_id !== undefined) {
      nextLaundryId = body.laundry_id
    }

    if (nextRole === 'super_admin') {
      nextLaundryId = null
    } else if (!nextLaundryId) {
      return jsonResponse({ error: 'Informe a lavanderia para este perfil' }, 400)
    }

    const allowed = await callerCanManageTarget(
      supabaseAdmin,
      caller.id,
      roleRow.user_id,
      nextRole,
      nextLaundryId,
      isSuperAdmin,
      grantedAs,
    )
    if (!allowed) {
      return jsonResponse({ error: 'Sem permissão para editar este perfil' }, 403)
    }

    const roleChanged = nextRole !== roleRow.role || nextLaundryId !== roleRow.laundry_id
    if (roleChanged) {
      let dupQuery = supabaseAdmin
        .from('user_roles')
        .select('id')
        .eq('user_id', roleRow.user_id)
        .eq('role', nextRole)
        .neq('id', roleRow.id)

      if (nextLaundryId) {
        dupQuery = dupQuery.eq('laundry_id', nextLaundryId)
      } else {
        dupQuery = dupQuery.is('laundry_id', null)
      }

      const { data: duplicate } = await dupQuery.maybeSingle()
      if (duplicate) {
        return jsonResponse(
          { error: 'Este usuário já possui esse perfil nesta lavanderia' },
          409,
        )
      }

      const { error: updateRoleError } = await supabaseAdmin
        .from('user_roles')
        .update({ role: nextRole, laundry_id: nextLaundryId })
        .eq('id', roleRow.id)

      if (updateRoleError) throw updateRoleError
    }

    if (body.full_name !== undefined) {
      const { error: profileError } = await supabaseAdmin
        .from('profiles')
        .update({ full_name: body.full_name || null })
        .eq('user_id', roleRow.user_id)

      if (profileError) throw profileError

      const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(roleRow.user_id)
      if (authUser.user) {
        await supabaseAdmin.auth.admin.updateUserById(roleRow.user_id, {
          user_metadata: {
            ...authUser.user.user_metadata,
            full_name: body.full_name || authUser.user.email?.split('@')[0],
          },
        })
      }
    }

    if (body.password) {
      const { error: pwError } = await supabaseAdmin.auth.admin.updateUserById(roleRow.user_id, {
        password: body.password,
      })
      if (pwError) throw pwError
    }

    let canRelease: boolean | null = null
    const effectiveLaundryId = nextLaundryId
    if (RELEASE_PERMISSION_ROLES.includes(nextRole) && effectiveLaundryId) {
      if (body.can_release !== undefined) {
        if (!isSuperAdmin) {
          const { data: canManageRelease, error: releaseRpcError } = await supabaseAdmin.rpc(
            'can_manage_release_permission',
            {
              _actor: caller.id,
              _target_user: roleRow.user_id,
              _laundry_id: effectiveLaundryId,
            },
          )
          if (releaseRpcError || canManageRelease !== true) {
            return jsonResponse({ error: 'Sem permissão para alterar liberação manual' }, 403)
          }
        }
        canRelease = body.can_release
        const { error: permError } = await supabaseAdmin.from('operator_release_permissions').upsert(
          {
            user_id: roleRow.user_id,
            laundry_id: effectiveLaundryId,
            can_release: canRelease,
            granted_by: caller.id,
          },
          { onConflict: 'user_id,laundry_id' },
        )
        if (permError) throw permError
      }
    } else if (roleChanged && roleRow.laundry_id && RELEASE_PERMISSION_ROLES.includes(roleRow.role as AppRole)) {
      await supabaseAdmin
        .from('operator_release_permissions')
        .delete()
        .eq('user_id', roleRow.user_id)
        .eq('laundry_id', roleRow.laundry_id)
    }

    return jsonResponse({
      success: true,
      user: {
        user_id: roleRow.user_id,
        email,
        role: nextRole,
        laundry_id: nextLaundryId,
        can_release: canRelease,
      },
    })
  } catch (error: unknown) {
    console.error('Error updating user:', error)
    return jsonResponse({ error: getErrorMessage(error) }, 500)
  }
})