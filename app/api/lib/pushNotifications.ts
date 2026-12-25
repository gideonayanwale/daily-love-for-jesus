import { getDb } from "../queries/connection";
import { pushTokens, notifications, groupMembers } from "@db/schema";
import { eq, inArray, and } from "drizzle-orm";
import { env } from "./env";

interface SendPushOptions {
  userIds?: string[];
  groupId?: number;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  category?: string;
}

/**
 * Sends targeted push notifications to Expo client devices and stores in-app notifications.
 */
export async function sendTargetedPushNotification(options: SendPushOptions) {
  const db = await getDb();
  let recipientIds = options.userIds ?? [];

  // If groupId is provided, resolve all active group members
  if (options.groupId && recipientIds.length === 0) {
    const members = await db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, options.groupId), eq(groupMembers.status, "active")));

    recipientIds = members.map((m) => m.userId);
  }

  if (recipientIds.length === 0) {
    return { sent: 0, recipientCount: 0 };
  }

  // 1. Create in-app notifications for each recipient
  const notificationRows = recipientIds.map((userId) => ({
    userId,
    groupId: options.groupId ?? null,
    title: options.title,
    body: options.body,
    category: options.category ?? "announcement",
    resourceType: options.data?.resourceType ?? "group",
    resourceId: options.data?.resourceId ? String(options.data.resourceId) : null,
    isRead: false,
  }));

  let stored = false;
  try {
    await db.insert(notifications).values(notificationRows);
    stored = true;
  } catch (err) {
    console.error("[push] Failed to record in-app notifications:", err);
  }

  // Wake each recipient's private in-app inbox. The event contains no message
  // body or user data; the client reloads only its own records through tRPC.
  if (stored && env.supabaseUrl && env.supabaseServiceRoleKey) {
    for (let offset = 0; offset < recipientIds.length; offset += 100) {
      const messages = recipientIds.slice(offset, offset + 100).map((userId) => ({
        topic: `user-notifications:${userId}`,
        event: "notification_created",
        payload: { category: options.category ?? "announcement" },
      }));
      try {
        const response = await fetch(`${env.supabaseUrl}/realtime/v1/api/broadcast?private=true`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: env.supabaseServiceRoleKey,
            Authorization: `Bearer ${env.supabaseServiceRoleKey}`,
          },
          body: JSON.stringify({ messages }),
        });
        if (!response.ok) console.error("[push] Notification realtime broadcast failed:", response.status);
      } catch (error) {
        console.error("[push] Notification realtime broadcast error:", error);
      }
    }
  }

  // 2. Fetch push tokens for recipient users
  const tokens = await db
    .select({ token: pushTokens.token, platform: pushTokens.platform })
    .from(pushTokens)
    .where(inArray(pushTokens.userId, recipientIds));

  if (tokens.length === 0) {
    return { sent: 0, recipientCount: recipientIds.length };
  }

  // 3. Dispatch to Expo Push API
  const messages = tokens.map((t) => ({
    to: t.token,
    sound: "default",
    title: options.title,
    body: options.body,
    data: options.data || {},
    badge: 1,
  }));

  try {
    const response = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Accept-Encoding": "gzip, deflate",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(messages),
    });

    const result = await response.json();
    return { sent: messages.length, recipientCount: recipientIds.length, result };
  } catch (err) {
    console.warn("[push] Expo push dispatch error (will still show in-app):", err);
    return { sent: 0, recipientCount: recipientIds.length, error: String(err) };
  }
}
