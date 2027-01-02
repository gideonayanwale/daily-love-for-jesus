import { getDb } from "../queries/connection";
import { getSupabaseServiceRoleClient } from "./supabase";
import { pushTokens, notifications, groupMembers, users } from "@db/schema";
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

  recipientIds = [...new Set(recipientIds)];
  if (recipientIds.length === 0) {
    return { sent: 0, recipientCount: 0 };
  }

  // Validate recipients against Supabase Auth profiles through service-role
  // REST; the direct Supabase PostgreSQL connection can be unavailable while
  // Neon notifications and Expo push delivery remain healthy.
  const accountRest = getSupabaseServiceRoleClient();
  const { data: accountProfiles, error: accountError } = await accountRest
    .from("users")
    .select("id,email,name,avatar,created_at,last_sign_in_at")
    .in("id", recipientIds);
  if (accountError) {
    throw new Error(`Push recipients could not be verified against Supabase: ${accountError.message}`);
  }
  const profiles = (accountProfiles ?? []).map((profile: any) => ({
    id: profile.id,
    email: profile.email ?? null,
    name: profile.name ?? "Believer",
    avatar: profile.avatar ?? null,
    createdAt: profile.created_at ? new Date(profile.created_at) : new Date(),
    lastSignInAt: profile.last_sign_in_at ? new Date(profile.last_sign_in_at) : new Date(),
  }));
  recipientIds = profiles.map((profile: { id: string }) => profile.id);
  if (profiles.length) {
    const now = new Date();
    await db.insert(users).values(profiles.map((profile: any) => ({
      id: profile.id,
      email: profile.email,
      name: profile.name,
      avatar: profile.avatar,
      role: "user",
      createdAt: profile.createdAt,
      updatedAt: now,
      lastSignInAt: profile.lastSignInAt,
    }))).onConflictDoNothing({ target: users.id });
  }
  if (recipientIds.length === 0) return { sent: 0, recipientCount: 0 };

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
    for (let offset = 0; offset < notificationRows.length; offset += 500) {
      await db.insert(notifications).values(notificationRows.slice(offset, offset + 500));
    }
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
    .where(and(inArray(pushTokens.userId, recipientIds), eq(pushTokens.platform, "expo")));

  if (tokens.length === 0) {
    return { sent: 0, recipientCount: recipientIds.length };
  }

  // 3. Dispatch to Expo Push API
  const uniqueTokens = [...new Set(tokens.map((token) => token.token))];
  const messages = uniqueTokens.map((token) => ({
    to: token,
    sound: "default",
    title: options.title,
    body: options.body,
    data: options.data || {},
    badge: 1,
  }));

  // Expo accepts at most 100 messages per request. Keep successful tickets
  // when a later batch fails so a partial provider outage is reported accurately.
  const tickets: unknown[] = [];
  const errors: string[] = [];
  let sent = 0;
  for (let offset = 0; offset < messages.length; offset += 100) {
    try {
      const response = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(messages.slice(offset, offset + 100)),
      });
      if (!response.ok) throw new Error(`Expo HTTP ${response.status}`);
      const result = await response.json() as { data?: unknown[] };
      const batchTickets = Array.isArray(result.data) ? result.data : [];
      tickets.push(...batchTickets);
      sent += batchTickets.filter((ticket) =>
        typeof ticket === "object" && ticket !== null && "status" in ticket && ticket.status === "ok"
      ).length;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
      console.warn("[push] Expo push batch failed (in-app notification remains available):", err);
    }
  }
  return {
    sent,
    recipientCount: recipientIds.length,
    attempted: messages.length,
    tickets,
    ...(errors.length ? { errors } : {}),
  };
}


/** Sends a personal devotional/announcement notification to every registered account. */
export async function sendNotificationToAllUsers(
  options: Omit<SendPushOptions, "userIds" | "groupId">,
) {
  const accountRest = getSupabaseServiceRoleClient();
  const userIds: string[] = [];
  const pageSize = 1000;
  let offset = 0;
  while (true) {
    const { data, error } = await accountRest.from("users")
      .select("id")
      .order("created_at", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(`All-user notification recipient lookup failed: ${error.message}`);
    const page = data ?? [];
    userIds.push(...page.map((account: { id: string }) => account.id));
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return sendTargetedPushNotification({
    ...options,
    userIds,
  });
}
