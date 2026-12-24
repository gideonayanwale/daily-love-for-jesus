export interface SuperAdminIdentity {
  id: string | null | undefined;
  email?: string | null;
}

export interface SuperAdminConfiguration {
  userId?: string | null;
  email?: string | null;
}

function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

/**
 * Super Admin authority requires the configured Supabase Auth UUID AND its
 * configured email to match the user returned by verified Supabase Auth.
 * The email is a consistency pin only; it never grants access by itself.
 */
export function isConfiguredSuperAdmin(
  identity: SuperAdminIdentity,
  configuration: SuperAdminConfiguration = {
    userId: process.env.ADMIN_USER_ID,
    email: process.env.ADMIN_EMAIL,
  },
): boolean {
  const configuredUserId = configuration.userId?.trim();
  const configuredEmail = normalizeEmail(configuration.email);

  return Boolean(
    configuredUserId &&
    configuredEmail &&
    identity.id &&
    identity.id === configuredUserId &&
    normalizeEmail(identity.email) === configuredEmail,
  );
}
