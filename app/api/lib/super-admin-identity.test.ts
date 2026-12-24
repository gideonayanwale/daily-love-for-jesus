import { describe, expect, it } from "vitest";
import { isConfiguredSuperAdmin } from "./super-admin-identity";

const configuration = {
  userId: "52a2ed16-db2c-4257-afc7-820cd88e4404",
  email: "ayanwalegideon@gmail.com",
};

describe("configured Super Admin identity", () => {
  it("accepts the exact configured Supabase Auth identity", () => {
    expect(
      isConfiguredSuperAdmin(
        { id: configuration.userId, email: configuration.email },
        configuration,
      ),
    ).toBe(true);
  });

  it("normalizes email case and surrounding whitespace", () => {
    expect(
      isConfiguredSuperAdmin(
        { id: configuration.userId, email: " AyanwaleGideon@Gmail.com " },
        configuration,
      ),
    ).toBe(true);
  });

  it("rejects a matching email on a different account", () => {
    expect(
      isConfiguredSuperAdmin({ id: "someone-else", email: configuration.email }, configuration),
    ).toBe(false);
  });

  it("rejects a matching account ID with a different email", () => {
    expect(
      isConfiguredSuperAdmin(
        { id: configuration.userId, email: "other@example.com" },
        configuration,
      ),
    ).toBe(false);
  });

  it("fails closed when either configuration value is missing", () => {
    expect(
      isConfiguredSuperAdmin(
        { id: configuration.userId, email: configuration.email },
        { userId: configuration.userId },
      ),
    ).toBe(false);
    expect(
      isConfiguredSuperAdmin(
        { id: configuration.userId, email: configuration.email },
        { email: configuration.email },
      ),
    ).toBe(false);
  });
});
