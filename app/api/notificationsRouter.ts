import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { createRouter, adminQuery, authedQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { notifications } from "@db/schema";
import { env } from "./lib/env";
import { sendNotificationToAllUsers, sendTargetedPushNotification } from "./lib/pushNotifications";

type NotificationCategory = "announcement" | "devotional" | "community" | "admin_message" | "reminder" | "system";

async function broadcastDashboardRefresh(category: NotificationCategory): Promise<boolean> {
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) return false;
  try {
    const response = await fetch(`${env.supabaseUrl}/realtime/v1/api/broadcast?private=true`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: env.supabaseServiceRoleKey,
        Authorization: `Bearer ${env.supabaseServiceRoleKey}`,
      },
      body: JSON.stringify({
        messages: [{
          topic: "notifications:all",
          event: "notification_created",
          payload: { category },
        }],
      }),
    });
    return response.ok;
  } catch (error) {
    console.error("[notifications] Dashboard Realtime broadcast failed:", error);
    return false;
  }
}

export const notificationsRouter = createRouter({
  recordSecurityEvent: authedQuery
    .input(z.object({ eventType: z.enum(["sign_in", "account_created"]) }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const cutoff = new Date(Date.now() - 15 * 60 * 1000);
      const existing = await db.select({ id: notifications.id })
        .from(notifications)
        .where(and(
          eq(notifications.userId, ctx.user.id),
          eq(notifications.category, "system"),
          eq(notifications.resourceType, "security"),
          eq(notifications.resourceId, input.eventType),
          gte(notifications.createdAt, cutoff),
        ))
        .limit(1);
      if (existing.length) return { recorded: false };

      const details = input.eventType === "sign_in"
        ? { title: "New sign-in to your account", body: "A sign-in to your Daily Love for Jesus account was completed." }
        : { title: "Your account is ready", body: "Your Daily Love for Jesus account was created successfully." };
      const result = await sendTargetedPushNotification({
        userIds: [ctx.user.id],
        ...details,
        category: "system",
        data: { resourceType: "security", resourceId: input.eventType },
      });
      return { recorded: result.recipientCount > 0 };
    }),

  send: adminQuery
    .input(z.object({
      title: z.string().trim().min(1).max(255),
      body: z.string().trim().min(1).max(10000),
      sendToAll: z.boolean().default(false),
      userIds: z.array(z.string().uuid()).max(500).optional(),
      category: z.enum(["announcement", "devotional", "community", "admin_message", "reminder", "system"]).default("admin_message"),
      resourceType: z.string().max(50).optional(),
      resourceId: z.string().max(100).optional(),
    }))
    .mutation(async ({ input }) => {
      if (input.sendToAll && input.userIds?.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Choose all users or selected users, not both." });
      }
      if (!input.sendToAll && !input.userIds?.length) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Select recipients or enable send to all users." });
      }
      const options = {
        title: input.title,
        body: input.body,
        category: input.category,
        data: { resourceType: input.resourceType ?? "admin_message", resourceId: input.resourceId ?? "" },
      };
      const result = input.sendToAll
        ? await sendNotificationToAllUsers(options)
        : await sendTargetedPushNotification({ ...options, userIds: input.userIds });
      const realtimeDelivered = result.recipientCount > 0
        ? await broadcastDashboardRefresh(input.category)
        : false;
      return { success: result.recipientCount > 0, recipientCount: result.recipientCount, realtimeDelivered };
    }),

  list: authedQuery.query(async ({ ctx }) => {
    const db = await getDb();
    return db.select({
      id: notifications.id,
      title: notifications.title,
      body: notifications.body,
      category: notifications.category,
      resourceType: notifications.resourceType,
      resourceId: notifications.resourceId,
      isRead: notifications.isRead,
      createdAt: notifications.createdAt,
    }).from(notifications)
      .where(eq(notifications.userId, ctx.user.id))
      .orderBy(desc(notifications.createdAt))
      .limit(100);
  }),

  markRead: authedQuery
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const updated = await db.update(notifications).set({ isRead: true })
        .where(and(eq(notifications.id, input.id), eq(notifications.userId, ctx.user.id)))
        .returning({ id: notifications.id });
      if (!updated.length) throw new TRPCError({ code: "NOT_FOUND", message: "Notification not found." });
      return { success: true };
    }),

  markAllRead: authedQuery.mutation(async ({ ctx }) => {
    const db = await getDb();
    const updated = await db.update(notifications).set({ isRead: true })
      .where(and(eq(notifications.userId, ctx.user.id), eq(notifications.isRead, false)))
      .returning({ id: notifications.id });
    return { success: true, updated: updated.length };
  }),

  summary: authedQuery.query(async ({ ctx }) => {
    const db = await getDb();
    const [items, unread] = await Promise.all([
      db.select({
        id: notifications.id,
        title: notifications.title,
        body: notifications.body,
        category: notifications.category,
        isRead: notifications.isRead,
        createdAt: notifications.createdAt,
      }).from(notifications)
        .where(eq(notifications.userId, ctx.user.id))
        .orderBy(desc(notifications.createdAt))
        .limit(30),
      db.select({ count: sql<number>`cast(count(*) as int)` })
        .from(notifications)
        .where(and(eq(notifications.userId, ctx.user.id), eq(notifications.isRead, false))),
    ]);
    return {
      items,
      unreadCount: Number(unread[0]?.count ?? 0),
      canSend: ctx.isSuperAdmin === true || ctx.user.role === "elevated_admin",
    };
  }),

  markDashboardRead: authedQuery
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const [updated] = await db.update(notifications).set({ isRead: true })
        .where(and(eq(notifications.id, input.id), eq(notifications.userId, ctx.user.id)))
        .returning({ id: notifications.id });
      if (!updated) throw new TRPCError({ code: "NOT_FOUND", message: "Notification not found." });
      return { success: true };
    }),

  sendBroadcast: adminQuery
    .input(z.object({
      title: z.string().trim().min(3).max(160),
      body: z.string().trim().min(3).max(3000),
      category: z.enum(["announcement", "reminder", "system"]).default("announcement"),
    }))
    .mutation(async ({ input }) => {
      const result = await sendNotificationToAllUsers({
        title: input.title,
        body: input.body,
        category: input.category,
        data: { resourceType: "broadcast" },
      });
      const realtimeDelivered = result.recipientCount > 0
        ? await broadcastDashboardRefresh(input.category)
        : false;
      return { success: result.recipientCount > 0, recipientCount: result.recipientCount, realtimeDelivered };
    }),
});
