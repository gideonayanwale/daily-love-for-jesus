export type AuthProfileStatus =
  | "checking"
  | "unauthenticated"
  | "profile-pending"
  | "profile-ready"
  | "profile-error"
  | "profile-unavailable";

export type AuthProfileStateInput = {
  isAuthChecking: boolean;
  hasSession: boolean;
  isProfileLoading: boolean;
  hasProfile: boolean;
  hasProfileError: boolean;
};

export function getAuthProfileStatus({
  isAuthChecking,
  hasSession,
  isProfileLoading,
  hasProfile,
  hasProfileError,
}: AuthProfileStateInput): AuthProfileStatus {
  if (isAuthChecking) return "checking";
  if (!hasSession) return "unauthenticated";
  if (isProfileLoading) return "profile-pending";
  if (hasProfileError) return "profile-error";
  if (hasProfile) return "profile-ready";
  return "profile-unavailable";
}
