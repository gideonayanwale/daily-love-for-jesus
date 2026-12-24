import { describe, expect, it } from "vitest";
import { canManageCommunity } from "./community-role-authorization";

describe("community management role boundary", () => {
  it("allows an active Community Owner", () => {
    expect(canManageCommunity({ role: "COMMUNITY_OWNER", status: "active" })).toBe(true);
  });

  it("allows an active Community Admin", () => {
    expect(canManageCommunity({ role: "COMMUNITY_ADMIN", status: "active" })).toBe(true);
  });

  it("rejects ordinary members and moderators", () => {
    expect(canManageCommunity({ role: "MEMBER", status: "active" })).toBe(false);
    expect(canManageCommunity({ role: "COMMUNITY_MODERATOR", status: "active" })).toBe(false);
  });

  it("rejects suspended, pending, or removed owners", () => {
    for (const status of ["suspended", "pending", "removed"]) {
      expect(canManageCommunity({ role: "COMMUNITY_OWNER", status })).toBe(false);
    }
  });

  it("fails closed without a membership", () => {
    expect(canManageCommunity(null)).toBe(false);
    expect(canManageCommunity(undefined)).toBe(false);
  });
});
