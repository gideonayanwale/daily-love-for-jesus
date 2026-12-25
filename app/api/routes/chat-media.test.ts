import { describe, expect, it } from "vitest";
import { canAttachUploadedChatMedia } from "./chat-media";

const channel = { channelType: "group", channelId: "42", userId: "uploader-1", epoch: 7 };

function media(overrides: Record<string, unknown> = {}) {
  return {
    channelType: "group",
    channelId: "42",
    keyEpoch: 7,
    uploadedAt: new Date("2026-12-24T00:00:00.000Z"),
    status: "uploaded",
    uploaderId: "uploader-1",
    // Deliberately expired: completed uploads remain attachable to their
    // sender's queued message after the one-hour completion ticket expires.
    expiresAt: new Date("2026-12-24T01:00:00.000Z"),
    ...overrides,
  };
}

describe("canAttachUploadedChatMedia", () => {
  it("allows the uploader to attach a completed upload after ticket expiry", () => {
    expect(
      canAttachUploadedChatMedia(
        media(),
        channel.channelType,
        channel.channelId,
        channel.userId,
        channel.epoch,
      ),
    ).toBe(true);
  });

  it("rejects uploads that have not completed", () => {
    expect(
      canAttachUploadedChatMedia(
        media({ uploadedAt: null, status: "pending" }),
        channel.channelType,
        channel.channelId,
        channel.userId,
        channel.epoch,
      ),
    ).toBe(false);
  });

  it("rejects another user's upload", () => {
    expect(
      canAttachUploadedChatMedia(
        media({ uploaderId: "another-user" }),
        channel.channelType,
        channel.channelId,
        channel.userId,
        channel.epoch,
      ),
    ).toBe(false);
  });

  it("rejects a different channel or key epoch", () => {
    expect(canAttachUploadedChatMedia(media(), "community", "42", channel.userId, channel.epoch)).toBe(false);
    expect(canAttachUploadedChatMedia(media(), "group", "43", channel.userId, channel.epoch)).toBe(false);
    expect(canAttachUploadedChatMedia(media(), "group", "42", channel.userId, 8)).toBe(false);
  });
});
