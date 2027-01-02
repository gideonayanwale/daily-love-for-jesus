import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendNotificationToAllUsersMock } = vi.hoisted(() => ({
  sendNotificationToAllUsersMock: vi.fn(),
}));

vi.mock("./lib/pushNotifications", () => ({
  sendNotificationToAllUsers: sendNotificationToAllUsersMock,
  sendTargetedPushNotification: vi.fn(),
}));

vi.mock("./lib/env", () => ({
  env: { supabaseUrl: "", supabaseServiceRoleKey: "" },
}));

import { notificationsRouter } from "./notificationsRouter";

function caller(role: string, isSuperAdmin = false) {
  return notificationsRouter.createCaller({
    req: new Request("https://example.test/api/trpc"),
    resHeaders: new Headers(),
    user: { id: "admin-user", role },
    isSuperAdmin,
  } as never);
}

describe("admin dashboard notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendNotificationToAllUsersMock.mockResolvedValue({ sent: 2, recipientCount: 2 });
  });

  it("allows elevated admins to send a broadcast to all users", async () => {
    const result = await caller("elevated_admin").sendBroadcast({
      title: "Ministry update",
      body: "The devotional has been updated.",
      category: "announcement",
    });

    expect(result).toEqual({
      success: true,
      recipientCount: 2,
      realtimeDelivered: false,
    });
    expect(sendNotificationToAllUsersMock).toHaveBeenCalledWith(expect.objectContaining({
      title: "Ministry update",
      body: "The devotional has been updated.",
      category: "announcement",
    }));
  });

  it("allows the configured super admin even when the profile role is user", async () => {
    await expect(caller("user", true).sendBroadcast({
      title: "Platform notice",
      body: "A new notice is available.",
    })).resolves.toMatchObject({ success: true, recipientCount: 2 });
  });

  it("rejects regular users from the broadcast action", async () => {
    await expect(caller("user").sendBroadcast({
      title: "Not allowed",
      body: "This must be blocked.",
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(sendNotificationToAllUsersMock).not.toHaveBeenCalled();
  });
});
