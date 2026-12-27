import { describe, expect, it } from "vitest";
import { pseudonymizeChatSender } from "./chat-privacy";

describe("community chat sender privacy", () => {
  it("returns a stable pseudonym without exposing the account ID", async () => {
    const first = await pseudonymizeChatSender("test-secret", "community", "community-1", "user-123");
    const second = await pseudonymizeChatSender("test-secret", "community", "community-1", "user-123");

    expect(first).toBe(second);
    expect(first).toMatch(/^member-[a-f0-9]{24}$/);
    expect(first).not.toContain("user-123");
  });

  it("scopes pseudonyms to a channel and a secret", async () => {
    const base = await pseudonymizeChatSender("test-secret", "community", "community-1", "user-123");
    const otherChannel = await pseudonymizeChatSender("test-secret", "community", "community-2", "user-123");
    const otherSecret = await pseudonymizeChatSender("rotated-secret", "community", "community-1", "user-123");

    expect(otherChannel).not.toBe(base);
    expect(otherSecret).not.toBe(base);
  });
});
