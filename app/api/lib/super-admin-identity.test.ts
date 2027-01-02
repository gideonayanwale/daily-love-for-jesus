import { describe, expect, it } from "vitest";
import { isConfiguredSuperAdmin } from "./super-admin-identity";

describe("deprecated environment-based Super Admin identity", () => {
  it("never grants authority even when legacy identity values match", () => {
    expect(isConfiguredSuperAdmin(
      { id: "52a2ed16-db2c-4257-afc7-820cd88e4404", email: "ayanwalegideon@gmail.com" },
      { userId: "52a2ed16-db2c-4257-afc7-820cd88e4404", email: "ayanwalegideon@gmail.com" },
    )).toBe(false);
  });

  it("never grants authority without configuration", () => {
    expect(isConfiguredSuperAdmin({ id: "user-id", email: "admin@example.test" })).toBe(false);
  });
});
