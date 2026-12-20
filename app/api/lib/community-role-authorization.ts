export interface CommunityManagementMembership {
  role?: string | null;
  status?: string | null;
}

/** Only active Community Owners and Community Admins can manage a fellowship. */
export function canManageCommunity(
  membership: CommunityManagementMembership | null | undefined,
): boolean {
  return Boolean(
    membership?.status === "active" &&
    (membership.role === "COMMUNITY_OWNER" || membership.role === "COMMUNITY_ADMIN"),
  );
}
