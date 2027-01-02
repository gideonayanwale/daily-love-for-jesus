/** Platform Admin is intentionally not sufficient for elevated backend procedures. */
export function canUseElevatedAdminProcedures(
  role?: string | null,
  isSuperAdmin = false,
): boolean {
  return isSuperAdmin || role === 'elevated_admin';
}
