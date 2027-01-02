export interface SuperAdminIdentity {
  id: string | null | undefined;
  email?: string | null;
}

export interface SuperAdminConfiguration {
  userId?: string | null;
  email?: string | null;
}

/**
 * @deprecated Super Admin authority is held in Supabase platform_admin_settings.
 * This compatibility helper intentionally never grants access.
 */
export function isConfiguredSuperAdmin(
  _identity: SuperAdminIdentity,
  _configuration?: SuperAdminConfiguration,
): boolean {
  return false;
}
