import { describe, expect, it } from "vitest";
import { canAccessAdminRoute, canSeeAdminNavigation } from "./adminRouteAccess";

describe("admin route access", () => {
  it("allows only the server-computed Super Admin identity regardless of profile role", () => {
    expect(canAccessAdminRoute({
      isAuthenticated: true,
      hasProfile: true,
      isSuperAdmin: true,
      hasError: false,
      role: "user",
    })).toBe(true);
  });

  it("allows Elevated Admin on platform administration routes", () => {
    expect(canAccessAdminRoute({
      isAuthenticated: true,
      hasProfile: true,
      isSuperAdmin: false,
      hasError: false,
      role: "elevated_admin",
    })).toBe(true);
  });

  it("rejects legacy admin and superadmin profile strings", () => {
    for (const role of ["admin", "superadmin", "user"]) {
      expect(canAccessAdminRoute({
        isAuthenticated: true,
        hasProfile: true,
        isSuperAdmin: false,
        hasError: false,
        role,
      })).toBe(false);
    }
  });

  it("rejects anonymous users and authentication errors", () => {
    expect(canAccessAdminRoute({
      isAuthenticated: false,
      hasProfile: false,
      isSuperAdmin: false,
      hasError: false,
    })).toBe(false);
    expect(canAccessAdminRoute({
      isAuthenticated: true,
      hasProfile: true,
      isSuperAdmin: false,
      hasError: true,
      role: "elevated_admin",
    })).toBe(false);
  });

  it("shows admin navigation only to the configured Super Admin or Elevated Admin", () => {
    expect(canSeeAdminNavigation(true, "user")).toBe(true);
    expect(canSeeAdminNavigation(false, "elevated_admin")).toBe(true);
    expect(canSeeAdminNavigation(false, "admin")).toBe(false);
    expect(canSeeAdminNavigation(false, "user")).toBe(false);
  });
});

  it("allows community administrators only when the server returns a managed group-creation community", async () => {
    const { canAccessGroupManagement } = await import("./adminRouteAccess");
    expect(canAccessGroupManagement({
      isAuthenticated: true, hasProfile: true, hasError: false, hasGroupCreationAccess: true,
    })).toBe(true);
    expect(canAccessGroupManagement({
      isAuthenticated: true, hasProfile: true, hasError: false, hasGroupCreationAccess: false,
    })).toBe(false);
    expect(canAccessGroupManagement({
      isAuthenticated: true, hasProfile: true, hasError: true, hasGroupCreationAccess: true,
    })).toBe(false);
  });
});
