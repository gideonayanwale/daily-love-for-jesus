const ADMIN_ROLES = ['admin', 'elevated_admin'];

type AdminAccess = {
  isAuthenticated: boolean;
  hasProfile: boolean;
  isSuperAdmin: boolean;
  hasError: boolean;
  role?: string | null;
};

/** Only the server-computed auth.me flag can grant Super Admin access. */
export function canAccessAdminRoute({
  isAuthenticated,
  hasProfile,
  isSuperAdmin,
  hasError,
  role,
}: AdminAccess): boolean {
  if (!isAuthenticated || hasError) return false;
  if (isSuperAdmin) return true;
  return hasProfile && !!role && ADMIN_ROLES.includes(role);
}

/** Controls visibility only; actual admin APIs still enforce server authorization. */
export function canSeeAdminNavigation(isSuperAdmin: boolean, role?: string | null): boolean {
  return isSuperAdmin || (!!role && ADMIN_ROLES.includes(role));
}
