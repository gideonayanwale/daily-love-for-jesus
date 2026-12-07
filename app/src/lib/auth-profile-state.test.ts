import { describe, expect, it } from "vitest";
import { getAuthProfileStatus } from "./auth-profile-state";

const authenticated = {
  isAuthChecking: false,
  hasSession: true,
  isProfileLoading: false,
  hasProfile: false,
  hasProfileError: false,
};

describe("getAuthProfileStatus", () => {
  it("waits for the initial Supabase auth event", () => {
    expect(getAuthProfileStatus({ ...authenticated, isAuthChecking: true }))
      .toBe("checking");
  });

  it("distinguishes a guest from an authenticated user", () => {
    expect(getAuthProfileStatus({ ...authenticated, hasSession: false }))
      .toBe("unauthenticated");
  });

  it("does not treat an auth session as a ready application profile", () => {
    expect(getAuthProfileStatus({ ...authenticated, isProfileLoading: true }))
      .toBe("profile-pending");
  });

  it("marks the profile ready only after the API returns it", () => {
    expect(getAuthProfileStatus({ ...authenticated, hasProfile: true }))
      .toBe("profile-ready");
  });

  it("surfaces a profile API failure as a distinct state", () => {
    expect(getAuthProfileStatus({ ...authenticated, hasProfileError: true }))
      .toBe("profile-error");
  });

  it("does not silently mark a missing profile as ready", () => {
    expect(getAuthProfileStatus(authenticated)).toBe("profile-unavailable");
  });
});
