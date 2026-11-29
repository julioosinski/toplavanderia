-- RBAC: múltiplas lavanderias por dono + escopo RLS por unidade
-- Configurações sensíveis (system_settings write) somente super_admin

CREATE OR REPLACE FUNCTION public.user_can_access_laundry(_user_id uuid, _laundry_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    _laundry_id IS NOT NULL
    AND (
      public.is_super_admin(_user_id)
      OR EXISTS (
        SELECT 1
        FROM public.user_roles ur
        WHERE ur.user_id = _user_id
          AND ur.laundry_id = _laundry_id
      )
    );
$$;

GRANT EXECUTE ON FUNCTION public.user_can_access_laundry(uuid, uuid) TO authenticated;

ALTER TABLE public.user_roles DROP CONSTRAINT IF EXISTS user_roles_user_id_role_key;

CREATE UNIQUE INDEX IF NOT EXISTS user_roles_user_role_laundry_unique
  ON public.user_roles (
    user_id,
    role,
    COALESCE(laundry_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- system_settings: leitura/escrita apenas administrador da plataforma
DROP POLICY IF EXISTS "Manage settings in own laundry" ON public.system_settings;
DROP POLICY IF EXISTS "Only admins can view settings" ON public.system_settings;
DROP POLICY IF EXISTS "View settings in own laundry" ON public.system_settings;
DROP POLICY IF EXISTS "Update settings in own laundry" ON public.system_settings;

CREATE POLICY "Platform admins manage system settings"
ON public.system_settings
FOR ALL
TO authenticated
USING (public.is_super_admin((select auth.uid())))
WITH CHECK (public.is_super_admin((select auth.uid())));

-- Máquinas: qualquer lavanderia autorizada em user_roles
DROP POLICY IF EXISTS "Manage machines in own laundry" ON public.machines;
DROP POLICY IF EXISTS "View machines based on role" ON public.machines;
DROP POLICY IF EXISTS "Admins can insert machines in own laundry" ON public.machines;
DROP POLICY IF EXISTS "Admins can update machines in own laundry" ON public.machines;
DROP POLICY IF EXISTS "Admins can delete machines in own laundry" ON public.machines;

CREATE POLICY "View machines scoped to authorized laundries"
ON public.machines
FOR SELECT
TO authenticated
USING (public.user_can_access_laundry((select auth.uid()), laundry_id));

CREATE POLICY "Laundry admins manage machines in authorized laundries"
ON public.machines
FOR ALL
TO authenticated
USING (
  public.is_super_admin((select auth.uid()))
  OR (
    public.has_role((select auth.uid()), 'admin'::public.app_role)
    AND public.user_can_access_laundry((select auth.uid()), laundry_id)
  )
)
WITH CHECK (
  public.is_super_admin((select auth.uid()))
  OR (
    public.has_role((select auth.uid()), 'admin'::public.app_role)
    AND public.user_can_access_laundry((select auth.uid()), laundry_id)
  )
);

-- Transações
DROP POLICY IF EXISTS "View transactions based on role" ON public.transactions;
DROP POLICY IF EXISTS "Manage transactions in own laundry" ON public.transactions;
DROP POLICY IF EXISTS "Authenticated users can create transactions" ON public.transactions;

CREATE POLICY "View transactions in authorized laundries"
ON public.transactions
FOR SELECT
TO authenticated
USING (
  (select auth.uid()) = user_id
  OR public.is_super_admin((select auth.uid()))
  OR public.user_can_access_laundry((select auth.uid()), laundry_id)
);

CREATE POLICY "Manage transactions in authorized laundries"
ON public.transactions
FOR UPDATE
TO authenticated
USING (
  public.is_super_admin((select auth.uid()))
  OR public.user_can_access_laundry((select auth.uid()), laundry_id)
);

CREATE POLICY "Insert transactions in authorized laundries"
ON public.transactions
FOR INSERT
TO authenticated
WITH CHECK (
  public.is_super_admin((select auth.uid()))
  OR public.user_can_access_laundry((select auth.uid()), laundry_id)
);

-- ESP32 / dispositivos: leitura na lavanderia autorizada; alterações apenas plataforma
DROP POLICY IF EXISTS "esp32_select_scoped" ON public.esp32_status;
DROP POLICY IF EXISTS "Admins can insert esp32_status" ON public.esp32_status;
DROP POLICY IF EXISTS "Admins can update esp32_status" ON public.esp32_status;

CREATE POLICY "View esp32 in authorized laundries"
ON public.esp32_status
FOR SELECT
TO authenticated
USING (public.user_can_access_laundry((select auth.uid()), laundry_id));

CREATE POLICY "Platform admins manage esp32"
ON public.esp32_status
FOR INSERT
TO authenticated
WITH CHECK (public.is_super_admin((select auth.uid())));

CREATE POLICY "Platform admins update esp32"
ON public.esp32_status
FOR UPDATE
TO authenticated
USING (public.is_super_admin((select auth.uid())));

DROP POLICY IF EXISTS "Manage devices in own laundry" ON public.authorized_devices;
DROP POLICY IF EXISTS "View devices based on role" ON public.authorized_devices;

CREATE POLICY "View authorized devices in scope"
ON public.authorized_devices
FOR SELECT
TO authenticated
USING (public.user_can_access_laundry((select auth.uid()), laundry_id));

CREATE POLICY "Platform admins manage authorized devices"
ON public.authorized_devices
FOR ALL
TO authenticated
USING (public.is_super_admin((select auth.uid())))
WITH CHECK (public.is_super_admin((select auth.uid())));