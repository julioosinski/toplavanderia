import type { AppRole } from '@/types/laundry';

/** Administrador da plataforma Top Automações (credenciais, firmware, dispositivos). */
export type PlatformAdminRole = 'super_admin';

/** Dono / gestor da lavanderia no painel (operação diária). */
export type LaundryOwnerRole = 'admin';

const ROLE_RANK: Record<AppRole, number> = {
  super_admin: 0,
  admin: 1,
  manager: 2,
  operator: 3,
  user: 4,
  totem_device: 5,
};

export function pickPrimaryRole(roles: AppRole[]): AppRole | null {
  if (!roles.length) return null;
  return [...roles].sort((a, b) => ROLE_RANK[a] - ROLE_RANK[b])[0];
}

export function isPlatformAdminRole(role: AppRole | null): boolean {
  return role === 'super_admin';
}

export function isLaundryOwnerRole(role: AppRole | null): boolean {
  return role === 'admin';
}

/** Menus e rotas sensíveis: somente super_admin. */
export const PLATFORM_ADMIN_ONLY_PATHS = [
  '/admin/settings',
  '/admin/esp32-diagnostics',
  '/admin/ble-diagnostics',
  '/admin/coffee-firmware',
  '/admin/dispositivos',
] as const;