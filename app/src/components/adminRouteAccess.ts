const ADMIN_ROLES = ['elevated_admin'];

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

/** Group creation is granted from the server-filtered community list, not profile labels. */
export function canAccessGroupManagement({
  isAuthenticated,
  hasProfile,
  hasError,
  hasGroupCreationAccess,
}: {
  isAuthenticated: boolean;
  hasProfile: boolean;
  hasError: boolean;
  hasGroupCreationAccess: boolean;
}): boolean {
  return isAuthenticated && hasProfile && !hasError && hasGroupCreationAccess;
}
