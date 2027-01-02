import { initTRPC, TRPCError } from '@trpc/server';
import { randomUUID } from 'node:crypto';
import superjson from 'superjson';
import { z } from 'zod';
import { and, desc, eq, gte, ilike, inArray, ne, or, sql } from 'drizzle-orm';
// @ts-ignore - the ESM package is synchronously loadable on the project's Node 24 runtime.
import { createRealtime } from '@neon/realtime/server';
// @ts-ignore - the ESM package is synchronously loadable on the project's Node 24 runtime.
import { drizzleAdapter } from '@neon/realtime-drizzle';
import * as schema from '@db/schema';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { BibleService } from '../bible/bible.service';
import { HymnsService } from '../hymns/hymns.service';
import { DevotionalsService } from '../devotionals/devotionals.service';
import { TelegramService } from '../telegram/telegram.service';
import { FavoritesService } from '../favorites/favorites.service';
import { CommunityService } from '../community/community.service';
import { canUseElevatedAdminProcedures } from './admin-procedure-access';
import * as cookie from 'cookie';
import { buildGatheringRouter } from './gathering.router';
import { buildReadingJourneyRouter } from './reading-journey.router';

let realtimeServer: any = null;

function getRealtimeServer() {
  const secret = process.env.NEON_REALTIME_SECRET?.trim();
  if (!secret) return null;
  if (!realtimeServer) {
    realtimeServer = createRealtime({
      secret,
      db: process.env.NEON_DATABASE_NAME || 'neondb',
      adapter: drizzleAdapter(),
    });
  }
  return realtimeServer;
}

export interface TrpcContext {
  req: any;
  res: any;
  user?: any;
  isSuperAdmin?: boolean;
  authError?: boolean;
}

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const createRouter = t.router;
const rejectInvalidCredential = t.middleware(async ({ ctx, next }) => {
  if (ctx.authError) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Invalid or expired authentication token' });
  }
  return next();
});
export const publicProcedure = t.procedure.use(rejectInvalidCredential);

const requireAuth = t.middleware(async (opts) => {
  const { ctx, next } = opts;
  if (!ctx.user) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
    });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

export const protectedProcedure = t.procedure.use(requireAuth);

const requireAdminRole = t.middleware(async ({ ctx, next }) => {
  if (!canUseElevatedAdminProcedures(ctx.user?.role, ctx.isSuperAdmin === true)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Administrator access required' });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});
const adminProcedure = protectedProcedure.use(requireAdminRole);

const requireElevatedAdminRole = t.middleware(async ({ ctx, next }) => {
  if (!ctx.user || (!ctx.isSuperAdmin && ctx.user.role !== 'elevated_admin')) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Elevated Admin access required' });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});
const elevatedAdminProcedure = protectedProcedure.use(requireElevatedAdminRole);

const requireStrictAdminRole = t.middleware(async ({ ctx, next }) => {
  if (!ctx.user || !ctx.isSuperAdmin) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Platform administrator access required' });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});
const strictAdminProcedure = protectedProcedure.use(requireStrictAdminRole);

export function buildAppRouter(
  authService: AuthService,
  bibleService: BibleService,
  hymnsService: HymnsService,
  devotionalsService: DevotionalsService,
  telegramService: TelegramService,
  favoritesService: FavoritesService,
  communityService: CommunityService,
  databaseService: DatabaseService,
  publishNotificationBroadcast: (payload: { id: number; title: string; body: string; category: string; createdAt: string }) => Promise<boolean> = async () => false,
) {
  const getAllAccountUserIds = async () => {
    const accountDb = databaseService.getAccountDb();
    const ids: string[] = [];
    const pageSize = 1000;
    let offset = 0;
    while (true) {
      const page = await accountDb.select({ id: schema.users.id })
        .from(schema.users)
        .orderBy(desc(schema.users.createdAt))
        .limit(pageSize)
        .offset(offset);
      ids.push(...page.map((row: { id: string }) => row.id));
      if (page.length < pageSize) break;
      offset += pageSize;
    }
    return ids;
  };

  const persistAndBroadcastNotifications = async (
    recipientIds: string[],
    notification: {
      title: string;
      body: string;
      category: string;
      resourceType?: string;
      resourceId?: string;
    },
  ) => {
    const uniqueIds = [...new Set(recipientIds)].filter(Boolean);
    if (!uniqueIds.length) return { recipientCount: 0, realtimeRecipients: 0, notificationId: null as number | null };
    const accountDb = databaseService.getAccountDb();
    const contentDb = databaseService.getContentDb();
    const deliveredIds: string[] = [];
    let notificationId: number | null = null;

    for (let offset = 0; offset < uniqueIds.length; offset += 500) {
      const batch = uniqueIds.slice(offset, offset + 500);
      const profiles = await accountDb.select({
        id: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        avatar: schema.users.avatar,
        createdAt: schema.users.createdAt,
        lastSignInAt: schema.users.lastSignInAt,
      }).from(schema.users).where(inArray(schema.users.id, batch));
      if (!profiles.length) continue;

      const now = new Date();
      await contentDb.insert(schema.users).values(profiles.map((profile: any) => ({
        id: profile.id,
        email: profile.email,
        name: profile.name ?? 'Believer',
        avatar: profile.avatar ?? null,
        role: 'user',
        createdAt: profile.createdAt ?? now,
        updatedAt: now,
        lastSignInAt: profile.lastSignInAt ?? now,
      }))).onConflictDoNothing({ target: schema.users.id });

      const inserted = await contentDb.insert(schema.notifications).values(profiles.map((profile: { id: string }) => ({
        userId: profile.id,
        title: notification.title.slice(0, 255),
        body: notification.body,
        category: notification.category,
        resourceType: notification.resourceType ?? null,
        resourceId: notification.resourceId ?? null,
        isRead: false,
      }))).returning({ id: schema.notifications.id });
      if (notificationId === null && inserted[0]) notificationId = inserted[0].id;
      deliveredIds.push(...profiles.map((profile: { id: string }) => profile.id));
    }

    const supabaseUrl = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    let realtimeRecipients = 0;
    if (supabaseUrl && serviceRoleKey) {
      for (let offset = 0; offset < deliveredIds.length; offset += 100) {
        const batch = deliveredIds.slice(offset, offset + 100);
        const messages = batch.map((userId) => ({
          topic: `user-notifications:${userId}`,
          event: 'notification_created',
          payload: { category: notification.category },
        }));
        try {
          const response = await fetch(`${supabaseUrl}/realtime/v1/api/broadcast?private=true`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: serviceRoleKey,
              Authorization: `Bearer ${serviceRoleKey}`,
            },
            body: JSON.stringify({ messages }),
          });
          if (response.ok) realtimeRecipients += batch.length;
          else console.error('[notifications] Realtime broadcast failed:', response.status);
        } catch (error) {
          console.error('[notifications] Realtime broadcast error:', error);
        }
      }
    }
    return { recipientCount: deliveredIds.length, realtimeRecipients, notificationId };
  };

  const recordAdminAuditEvent = async (
    actorId: string,
    action: string,
    resourceType: string,
    resourceId: string | null,
    metadata: Record<string, unknown> = {},
  ) => {
    try {
      await databaseService.getContentDb().insert(schema.auditLogs).values({
        actorId,
        action,
        resourceType,
        resourceId,
        metadata,
        occurredAt: new Date(),
      });
    } catch (error) {
      // The primary admin action has already succeeded. Audit failures are
      // logged for operators and must not turn a successful action into a
      // misleading client-side failure.
      console.error('[admin-audit] Failed to record administrative event:', error);
    }
  };

  return createRouter({
    realtime: createRouter({
      // This capability exposes only the metadata change clock, never app rows.
      changeClock: publicProcedure.query(async () => {
        const db = databaseService.getNeonDb();
        const realtime = getRealtimeServer();
        if (!db || !realtime) {
          throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Database realtime is not configured.' });
        }
        const query = db.select({
          id: schema.realtimeChangeClock.id,
          version: schema.realtimeChangeClock.version,
        }).from(schema.realtimeChangeClock)
          .where(eq(schema.realtimeChangeClock.id, 'all'));
        const sealedQuery = await realtime.query(query).seal();
        return { query: sealedQuery };
      }),
    }),
    anonymousLog: createRouter({
      list: strictAdminProcedure
        .input(z.object({
          limit: z.number().min(1).max(200).default(50),
          offset: z.number().min(0).default(0),
        }).optional())
        .query(async ({ input }) => {
          const db = databaseService.getDb();
          const limit = input?.limit ?? 50;
          const offset = input?.offset ?? 0;
          const [items, countResult] = await Promise.all([
            db.select()
              .from(schema.auditLogs)
              .where(eq(schema.auditLogs.action, 'anonymous_visit'))
              .orderBy(desc(schema.auditLogs.occurredAt))
              .limit(limit)
              .offset(offset),
            db.select({ count: sql<number>`cast(count(*) as int)` })
              .from(schema.auditLogs)
              .where(eq(schema.auditLogs.action, 'anonymous_visit')),
          ]);
          return {
            items: items.map((row: typeof items[number]) => ({
              id: row.id,
              ipAddress: row.ipAddress,
              resourceId: row.resourceId,
              userAgent: row.userAgent,
              metadata: row.metadata,
              occurredAt: row.occurredAt,
            })),
            total: countResult[0]?.count ?? 0,
          };
        }),
    }),
    ping: publicProcedure.query(() => ({ ok: true, ts: Date.now() })),

    notifications: createRouter({
      recordSecurityEvent: protectedProcedure
        .input(z.object({ eventType: z.enum(['sign_in', 'account_created']) }))
        .mutation(async ({ ctx, input }) => {
          const db = databaseService.getContentDb();
          const recentCutoff = new Date(Date.now() - 15 * 60 * 1000);
          const recent = await db.select({ id: schema.notifications.id })
            .from(schema.notifications)
            .where(and(
              eq(schema.notifications.userId, ctx.user.id),
              eq(schema.notifications.category, 'system'),
              eq(schema.notifications.resourceType, 'security'),
              eq(schema.notifications.resourceId, input.eventType),
              gte(schema.notifications.createdAt, recentCutoff),
            ))
            .limit(1);
          if (recent.length) return { recorded: false };
          const details = input.eventType === 'sign_in'
            ? {
                title: 'New sign-in to your account',
                body: 'A sign-in to your Daily Love for Jesus account was completed.',
              }
            : {
                title: 'Your account is ready',
                body: 'Your Daily Love for Jesus account was created successfully.',
              };
          const result = await persistAndBroadcastNotifications([ctx.user.id], {
            ...details,
            category: 'system',
            resourceType: 'security',
            resourceId: input.eventType,
          });
          return { recorded: result.recipientCount > 0 };
        }),
      send: adminProcedure
        .input(z.object({
          title: z.string().trim().min(1).max(255),
          body: z.string().trim().min(1).max(10000),
          sendToAll: z.boolean().default(false),
          userIds: z.array(z.string().uuid()).max(500).optional(),
          category: z.enum(['announcement', 'devotional', 'community', 'admin_message', 'reminder', 'system']).default('admin_message'),
          resourceType: z.string().trim().max(50).optional(),
          resourceId: z.string().trim().max(100).optional(),
        }))
        .mutation(async ({ ctx, input }) => {
          if (input.sendToAll && input.userIds?.length) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Choose all users or selected users, not both.' });
          }
          if (!input.sendToAll && !input.userIds?.length) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Select recipients or enable send to all users.' });
          }
          let recipientIds: string[];
          if (input.sendToAll) {
            recipientIds = await getAllAccountUserIds();
          } else {
            const requested = [...new Set(input.userIds ?? [])];
            const accountDb = databaseService.getAccountDb();
            const found = await accountDb.select({ id: schema.users.id })
              .from(schema.users)
              .where(inArray(schema.users.id, requested));
            if (found.length !== requested.length) {
              throw new TRPCError({ code: 'BAD_REQUEST', message: 'One or more recipients do not exist.' });
            }
            recipientIds = requested;
          }
          const result = await persistAndBroadcastNotifications(recipientIds, {
            title: input.title,
            body: input.body,
            category: input.category,
            resourceType: input.resourceType,
            resourceId: input.resourceId,
          });
          await recordAdminAuditEvent(
            ctx.user.id,
            'admin_notification_sent',
            'notification',
            input.resourceId ?? null,
            { category: input.category, recipientCount: result.recipientCount, sendToAll: input.sendToAll },
          );
          return { success: true, ...result };
        }),
      list: protectedProcedure.query(async ({ ctx }) => {
        const db = databaseService.getContentDb();
        return db.select({
          id: schema.notifications.id,
          title: schema.notifications.title,
          body: schema.notifications.body,
          category: schema.notifications.category,
          resourceType: schema.notifications.resourceType,
          resourceId: schema.notifications.resourceId,
          isRead: schema.notifications.isRead,
          createdAt: schema.notifications.createdAt,
        }).from(schema.notifications)
          .where(eq(schema.notifications.userId, ctx.user.id))
          .orderBy(desc(schema.notifications.createdAt))
          .limit(100);
      }),
      markRead: protectedProcedure
        .input(z.object({ id: z.number().int().positive() }))
        .mutation(async ({ ctx, input }) => {
          const db = databaseService.getContentDb();
          const updated = await db.update(schema.notifications)
            .set({ isRead: true })
            .where(and(
              eq(schema.notifications.id, input.id),
              eq(schema.notifications.userId, ctx.user.id),
            ))
            .returning({ id: schema.notifications.id });
          if (!updated.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'Notification not found.' });
          return { success: true };
        }),
      markAllRead: protectedProcedure.mutation(async ({ ctx }) => {
        const db = databaseService.getContentDb();
        const updated = await db.update(schema.notifications)
          .set({ isRead: true })
          .where(and(
            eq(schema.notifications.userId, ctx.user.id),
            eq(schema.notifications.isRead, false),
          ))
          .returning({ id: schema.notifications.id });
        return { success: true, updated: updated.length };
      }),
      summary: protectedProcedure.query(async ({ ctx }) => {
        const db = databaseService.getContentDb();
        const [items, unread] = await Promise.all([
          db.select({
            id: schema.notifications.id,
            title: schema.notifications.title,
            body: schema.notifications.body,
            category: schema.notifications.category,
            isRead: schema.notifications.isRead,
            createdAt: schema.notifications.createdAt,
          }).from(schema.notifications)
            .where(eq(schema.notifications.userId, ctx.user.id))
            .orderBy(desc(schema.notifications.createdAt)).limit(30),
          db.select({ count: sql<number>`cast(count(*) as int)` })
            .from(schema.notifications)
            .where(and(eq(schema.notifications.userId, ctx.user.id), eq(schema.notifications.isRead, false))),
        ]);
        return {
          items,
          unreadCount: Number(unread[0]?.count ?? 0),
          canSend: ctx.isSuperAdmin === true || ctx.user.role === 'elevated_admin',
        };
      }),
      markDashboardRead: protectedProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
        const db = databaseService.getContentDb();
        const [updated] = await db.update(schema.notifications).set({ isRead: true })
          .where(and(eq(schema.notifications.id, input.id), eq(schema.notifications.userId, ctx.user.id)))
          .returning({ id: schema.notifications.id });
        if (!updated) throw new TRPCError({ code: 'NOT_FOUND', message: 'Notification not found.' });
        return { success: true };
      }),
      sendBroadcast: adminProcedure.input(z.object({
        title: z.string().trim().min(3).max(160),
        body: z.string().trim().min(3).max(3000),
        category: z.enum(['announcement', 'reminder', 'system']).default('announcement'),
      })).mutation(async ({ ctx, input }) => {
        const recipientIds = await getAllAccountUserIds();
        const createdAt = new Date();
        const result = await persistAndBroadcastNotifications(recipientIds, {
          title: input.title,
          body: input.body,
          category: input.category,
          resourceType: 'broadcast',
          resourceId: ctx.user.id,
        });
        const realtimeDelivered = result.notificationId !== null && await publishNotificationBroadcast({
          id: result.notificationId,
          title: input.title,
          body: input.body,
          category: input.category,
          createdAt: createdAt.toISOString(),
        });
        await recordAdminAuditEvent(ctx.user.id, 'admin_notification_sent', 'notification', String(result.notificationId ?? ''), {
          category: input.category,
          recipientCount: result.recipientCount,
          sendToAll: true,
        });
        return {
          success: result.recipientCount > 0,
          recipientCount: result.recipientCount,
          realtimeRecipients: result.realtimeRecipients,
          realtimeDelivered,
        };
      }),
    }),


    activity: createRouter({
      record: protectedProcedure
        .input(z.object({
          contentId: z.string().trim().min(1).max(100),
          contentType: z.enum(['bible_chapter', 'devotional', 'hymn', 'reading_assignment']),
          bookNumber: z.number().int().positive().optional(),
          chapter: z.number().int().positive().optional(),
          translation: z.string().trim().min(1).max(20).optional(),
          translationCode: z.string().trim().min(1).max(20).optional(),
          startVerse: z.number().int().positive().max(1000).optional(),
          endVerse: z.number().int().positive().max(1000).optional(),
          timeSpent: z.number().int().min(1).max(86400),
          versesRead: z.number().int().min(0).max(1000).optional(),
          scrollDepth: z.number().int().min(0).max(100),
          completedAt: z.string().datetime(),
          clientLogId: z.string().trim().min(8).max(100),
          sessionId: z.string().uuid().optional(),
        }).refine((input) => input.startVerse === undefined || input.endVerse === undefined || input.endVerse >= input.startVerse, {
          message: 'The ending verse must not be before the starting verse.',
        }))
        .mutation(async ({ ctx, input }) => {
          const db = databaseService.getContentDb();
          const completedAt = new Date(input.completedAt);
          const now = Date.now();
          if (!Number.isFinite(completedAt.getTime()) || completedAt.getTime() > now + 5 * 60_000) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid activity timestamp.' });
          }

          const profileNow = new Date();
          await db.insert(schema.users).values({
            id: ctx.user.id,
            email: ctx.user.email ?? null,
            name: ctx.user.name ?? 'Believer',
            avatar: ctx.user.avatar ?? null,
            role: 'user',
            createdAt: ctx.user.createdAt ? new Date(ctx.user.createdAt) : profileNow,
            updatedAt: profileNow,
            lastSignInAt: ctx.user.lastSignInAt ? new Date(ctx.user.lastSignInAt) : profileNow,
          }).onConflictDoNothing({ target: schema.users.id });

          const translationCode = input.translationCode ?? input.translation ?? null;
          const translation = input.translation ?? input.translationCode ?? null;
          const inserted: Array<{ id: number }> = await databaseService.withReadingLogsDb(ctx.user.id, (readingDb: any) =>
            readingDb.insert(schema.readingLogs).values({
              userId: ctx.user.id,
              sessionId: input.sessionId ?? randomUUID(),
              contentId: input.contentId,
              contentType: input.contentType,
              bookNumber: input.bookNumber ?? null,
              chapter: input.chapter ?? null,
              translation,
              translationCode,
              startVerse: input.startVerse ?? null,
              endVerse: input.endVerse ?? null,
              timeSpent: input.timeSpent,
              versesRead: input.versesRead ?? 0,
              scrollDepth: input.scrollDepth,
              completedAt: completedAt.getTime() > now ? new Date(now) : completedAt,
              clientLogId: input.clientLogId,
            }).onConflictDoNothing({ target: schema.readingLogs.clientLogId }).returning({ id: schema.readingLogs.id }),
          );
          return { recorded: inserted.length > 0 };
        }),
      summary: protectedProcedure.query(async ({ ctx }) => {
        const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const { aggregateRows, dailyRows, recentRows } = await databaseService.withReadingLogsDb(ctx.user.id, async (readingDb: any) => {
          const [aggregateRows, dailyRows] = await Promise.all([
            readingDb.select({
              totalSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId})::int`,
              totalSeconds: sql<number>`coalesce(sum(${schema.readingLogs.timeSpent}), 0)::int`,
              // Sync segments store cumulative verse totals; take the max once per session.
              totalVersesRead: sql<number>`coalesce((select sum(session_verses) from (select max(verses_read) as session_verses from reading_logs where user_id = ${ctx.user.id} group by session_id) reading_session_totals), 0)::int`,
              bibleSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'bible_chapter')::int`,
              devotionalSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'devotional')::int`,
              hymnSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'hymn')::int`,
              completedSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where coalesce(${schema.readingLogs.scrollDepth}, 0) >= 90)::int`,
              completedBibleSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'bible_chapter' and coalesce(${schema.readingLogs.scrollDepth}, 0) >= 90)::int`,
              completedDevotionalSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'devotional' and coalesce(${schema.readingLogs.scrollDepth}, 0) >= 90)::int`,
              completedHymnSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'hymn' and coalesce(${schema.readingLogs.scrollDepth}, 0) >= 90)::int`,
              uniqueChapters: sql<number>`count(distinct ${schema.readingLogs.contentId}) filter (where ${schema.readingLogs.contentType} = 'bible_chapter')::int`,
              uniqueBooks: sql<number>`count(distinct ${schema.readingLogs.bookNumber}) filter (where ${schema.readingLogs.contentType} = 'bible_chapter' and ${schema.readingLogs.bookNumber} is not null)::int`,
              lastActivityAt: sql<Date | null>`max(${schema.readingLogs.completedAt})`,
              weekSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.completedAt} >= now() - interval '7 days')::int`,
              monthSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.completedAt} >= now() - interval '30 days')::int`,
            }).from(schema.readingLogs).where(eq(schema.readingLogs.userId, ctx.user.id)),
            readingDb.select({
              day: sql<string>`to_char(date_trunc('day', ${schema.readingLogs.completedAt}), 'YYYY-MM-DD')`,
              sessions: sql<number>`count(distinct ${schema.readingLogs.sessionId})::int`,
              seconds: sql<number>`coalesce(sum(${schema.readingLogs.timeSpent}), 0)::int`,
            }).from(schema.readingLogs)
              .where(and(eq(schema.readingLogs.userId, ctx.user.id), gte(schema.readingLogs.completedAt, since)))
              .groupBy(sql`date_trunc('day', ${schema.readingLogs.completedAt})`)
              .orderBy(sql`date_trunc('day', ${schema.readingLogs.completedAt})`),
          ]);

          const recentRows = await readingDb.select({
            sessionId: schema.readingLogs.sessionId,
            contentId: schema.readingLogs.contentId,
            contentType: schema.readingLogs.contentType,
            bookNumber: sql<number | null>`max(${schema.readingLogs.bookNumber})`,
            chapter: sql<number | null>`max(${schema.readingLogs.chapter})`,
            bookName: sql<string | null>`max(${schema.bibleBooks.name})`,
            translation: sql<string | null>`coalesce(max(${schema.readingLogs.translation}), max(${schema.readingLogs.translationCode}))`,
            translationCode: sql<string | null>`coalesce(max(${schema.readingLogs.translationCode}), max(${schema.readingLogs.translation}))`,
            versionName: sql<string | null>`max(${schema.bibleTranslations.fullName})`,
            startVerse: sql<number | null>`min(${schema.readingLogs.startVerse})`,
            endVerse: sql<number | null>`max(${schema.readingLogs.endVerse})`,
            timeSpent: sql<number>`coalesce(sum(${schema.readingLogs.timeSpent}), 0)::int`,
            versesRead: sql<number>`coalesce(max(${schema.readingLogs.versesRead}), 0)::int`,
            scrollDepth: sql<number | null>`max(${schema.readingLogs.scrollDepth})`,
            completedAt: sql<Date>`max(${schema.readingLogs.completedAt})`,
          }).from(schema.readingLogs)
            .leftJoin(schema.bibleBooks, eq(schema.bibleBooks.bookNumber, schema.readingLogs.bookNumber))
            .leftJoin(schema.bibleTranslations, eq(
              schema.bibleTranslations.code,
              sql`coalesce(${schema.readingLogs.translationCode}, ${schema.readingLogs.translation})`,
            ))
            .where(eq(schema.readingLogs.userId, ctx.user.id))
            .groupBy(schema.readingLogs.sessionId, schema.readingLogs.contentId, schema.readingLogs.contentType)
            .orderBy(desc(sql`max(${schema.readingLogs.completedAt})`))
            .limit(12);
          return { aggregateRows, dailyRows, recentRows };
        });
        const aggregate = aggregateRows[0];
        const dayKeys = new Set(dailyRows.map((row: { day: string }) => row.day));
        let streakDays = 0;
        const today = new Date().toISOString().slice(0, 10);
        const cursor = new Date(`${today}T00:00:00.000Z`);
        if (!dayKeys.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1);
        while (dayKeys.has(cursor.toISOString().slice(0, 10))) {
          streakDays += 1;
          cursor.setUTCDate(cursor.getUTCDate() - 1);
        }
        return {
          totalSessions: aggregate?.totalSessions ?? 0,
          totalSeconds: aggregate?.totalSeconds ?? 0,
          totalVersesRead: aggregate?.totalVersesRead ?? 0,
          bibleSessions: aggregate?.bibleSessions ?? 0,
          devotionalSessions: aggregate?.devotionalSessions ?? 0,
          hymnSessions: aggregate?.hymnSessions ?? 0,
          completedSessions: aggregate?.completedSessions ?? 0,
          completedBibleSessions: aggregate?.completedBibleSessions ?? 0,
          completedDevotionalSessions: aggregate?.completedDevotionalSessions ?? 0,
          completedHymnSessions: aggregate?.completedHymnSessions ?? 0,
          completionPercent: aggregate?.totalSessions ? Math.round((aggregate.completedSessions / aggregate.totalSessions) * 100) : 0,
          uniqueChapters: aggregate?.uniqueChapters ?? 0,
          uniqueBooks: aggregate?.uniqueBooks ?? 0,
          weekSessions: aggregate?.weekSessions ?? 0,
          monthSessions: aggregate?.monthSessions ?? 0,
          lastActivityAt: aggregate?.lastActivityAt ?? null,
          streakDays,
          daily: dailyRows,
          recent: recentRows,
        };
      }),
    }),


    userActivity: createRouter({
      list: strictAdminProcedure
        .input(z.object({
          limit: z.number().int().min(1).max(100).default(25),
          offset: z.number().int().min(0).max(100000).default(0),
          search: z.string().trim().max(160).optional(),
        }).optional())
        .query(async ({ input }) => {
          const contentDb = databaseService.getContentDb();
          const limit = input?.limit ?? 25;
          const offset = input?.offset ?? 0;
          const search = input?.search?.trim();
          const filter = search
            ? or(ilike(schema.users.name, `%${search}%`), ilike(schema.users.email, `%${search}%`))
            : undefined;
          let users: Array<{
            id: string;
            name: string | null;
            email: string | null;
            role: string;
            createdAt: Date | string | null;
            lastSignInAt: Date | string | null;
          }> = [];
          let total = 0;
          try {
            const accountDb = databaseService.getAccountDb();
            const [accountUsers, countRows] = await Promise.all([
              filter
                ? accountDb.select({
                    id: schema.users.id,
                    name: schema.users.name,
                    email: schema.users.email,
                    role: schema.users.role,
                    createdAt: schema.users.createdAt,
                    lastSignInAt: schema.users.lastSignInAt,
                  }).from(schema.users).where(filter).orderBy(desc(schema.users.createdAt)).limit(limit).offset(offset)
                : accountDb.select({
                    id: schema.users.id,
                    name: schema.users.name,
                    email: schema.users.email,
                    role: schema.users.role,
                    createdAt: schema.users.createdAt,
                    lastSignInAt: schema.users.lastSignInAt,
                  }).from(schema.users).orderBy(desc(schema.users.createdAt)).limit(limit).offset(offset),
              filter
                ? accountDb.select({ count: sql<number>`count(*)::int` }).from(schema.users).where(filter)
                : accountDb.select({ count: sql<number>`count(*)::int` }).from(schema.users),
            ]);
            users = accountUsers;
            total = countRows[0]?.count ?? 0;
          } catch (accountDbError) {
            // Keep Super Admin reporting available when direct PostgreSQL
            // connectivity is unavailable; Supabase remains the account source.
            const rest = databaseService.getAccountRestClient();
            let query = rest.from('users').select(
              'id,name,email,role,created_at,last_sign_in_at',
              { count: 'exact' },
            );
            if (search) {
              const safeSearch = search.replace(/[\\%_(),"]/g, (character: string) => String.fromCharCode(92) + character);
              query = query.or(`name.ilike.%${safeSearch}%,email.ilike.%${safeSearch}%`);
            }
            const { data, error, count } = await query
              .order('created_at', { ascending: false })
              .range(offset, offset + limit - 1);
            if (error) {
              throw new TRPCError({
                code: 'INTERNAL_SERVER_ERROR',
                message: 'The account database could not load the user activity report.',
                cause: accountDbError,
              });
            }
            users = (data ?? []).map((user: any) => ({
              id: user.id,
              name: user.name ?? null,
              email: user.email ?? null,
              role: user.role ?? 'user',
              createdAt: user.created_at,
              lastSignInAt: user.last_sign_in_at,
            }));
            total = count ?? 0;
          }
          const userIds = users.map((user: { id: string }) => user.id);
          const activityRows = userIds.length ? await contentDb.select({
            userId: schema.readingLogs.userId,
            totalSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId})::int`,
            totalSeconds: sql<number>`coalesce(sum(${schema.readingLogs.timeSpent}), 0)::int`,
            totalVersesRead: sql<number>`coalesce(sum(${schema.readingLogs.versesRead}), 0)::int`,
            bibleSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'bible_chapter')::int`,
            devotionalSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'devotional')::int`,
            hymnSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'hymn')::int`,
            completedSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where coalesce(${schema.readingLogs.scrollDepth}, 0) >= 90)::int`,
            completedBibleSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'bible_chapter' and coalesce(${schema.readingLogs.scrollDepth}, 0) >= 90)::int`,
            completedDevotionalSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'devotional' and coalesce(${schema.readingLogs.scrollDepth}, 0) >= 90)::int`,
            completedHymnSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.contentType} = 'hymn' and coalesce(${schema.readingLogs.scrollDepth}, 0) >= 90)::int`,
            uniqueChapters: sql<number>`count(distinct ${schema.readingLogs.contentId}) filter (where ${schema.readingLogs.contentType} = 'bible_chapter')::int`,
            uniqueBooks: sql<number>`count(distinct ${schema.readingLogs.bookNumber}) filter (where ${schema.readingLogs.contentType} = 'bible_chapter' and ${schema.readingLogs.bookNumber} is not null)::int`,
            weekSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.completedAt} >= now() - interval '7 days')::int`,
            monthSessions: sql<number>`count(distinct ${schema.readingLogs.sessionId}) filter (where ${schema.readingLogs.completedAt} >= now() - interval '30 days')::int`,
            lastActivityAt: sql<Date | null>`max(${schema.readingLogs.completedAt})`,
          }).from(schema.readingLogs).where(inArray(schema.readingLogs.userId, userIds)).groupBy(schema.readingLogs.userId) : [];
          const streakRows = userIds.length ? await contentDb.select({
            userId: schema.readingLogs.userId,
            day: sql<string>`to_char(date_trunc('day', ${schema.readingLogs.completedAt}), 'YYYY-MM-DD')`,
          }).from(schema.readingLogs)
            .where(and(
              inArray(schema.readingLogs.userId, userIds),
              gte(schema.readingLogs.completedAt, sql`now() - interval '365 days'`),
            ))
            .groupBy(schema.readingLogs.userId, sql`date_trunc('day', ${schema.readingLogs.completedAt})`) : [];
          const daysByUser = new Map<string, Set<string>>();
          for (const row of streakRows) {
            if (!daysByUser.has(row.userId)) daysByUser.set(row.userId, new Set());
            daysByUser.get(row.userId)!.add(row.day);
          }
          const getStreakDays = (days: Set<string>) => {
            let cursor = new Date();
            let key = cursor.toISOString().slice(0, 10);
            if (!days.has(key)) {
              cursor.setUTCDate(cursor.getUTCDate() - 1);
              key = cursor.toISOString().slice(0, 10);
            }
            let streak = 0;
            while (days.has(key) && streak < 365) {
              streak += 1;
              cursor.setUTCDate(cursor.getUTCDate() - 1);
              key = cursor.toISOString().slice(0, 10);
            }
            return streak;
          };
          const byUser = new Map(activityRows.map((row: any) => [row.userId, row]));
          return {
            items: users.map((user: { id: string }) => {
              const activity: any = byUser.get(user.id) ?? {};
              const totalSessions = activity.totalSessions ?? 0;
              const completedSessions = activity.completedSessions ?? 0;
              return {
                ...user,
                totalSessions,
                totalSeconds: activity.totalSeconds ?? 0,
                totalVersesRead: activity.totalVersesRead ?? 0,
                bibleSessions: activity.bibleSessions ?? 0,
                devotionalSessions: activity.devotionalSessions ?? 0,
                hymnSessions: activity.hymnSessions ?? 0,
                completedSessions,
                completedBibleSessions: activity.completedBibleSessions ?? 0,
                completedDevotionalSessions: activity.completedDevotionalSessions ?? 0,
                completedHymnSessions: activity.completedHymnSessions ?? 0,
                completionPercent: totalSessions ? Math.round((completedSessions / totalSessions) * 100) : 0,
                uniqueChapters: activity.uniqueChapters ?? 0,
                uniqueBooks: activity.uniqueBooks ?? 0,
                streakDays: getStreakDays(daysByUser.get(user.id) ?? new Set<string>()),
                weekSessions: activity.weekSessions ?? 0,
                monthSessions: activity.monthSessions ?? 0,
                lastActivityAt: activity.lastActivityAt ?? null,
              };
            }),
            total,
          };
        }),
    }),

    superAdminOverview: strictAdminProcedure.query(async () => {
      // Reconcile the complete administrator roster when the Super Admin opens
      // the platform dashboard, including newly appointed Elevated Admins.
      try {
        await communityService.ensureAllAdminRingMemberships();
      } catch (error) {
        console.warn('[super-admin-overview] THE RING reconciliation failed:', error);
      }

      let databaseHealth: Awaited<ReturnType<typeof databaseService.checkHealth>> = {
        neon: { connected: false, error: 'health_check_failed' },
        supabase: { connected: false, error: 'health_check_failed' },
      };
      try {
        // Refresh connection state before selecting the active content database.
        // This allows the configured Supabase fallback to be selected when Neon
        // is unreachable instead of repeatedly querying a stale Neon client.
        databaseHealth = await databaseService.checkHealth();
      } catch (error) {
        console.error('[super-admin-overview] database connectivity check failed:', error);
      }

      let contentDb: any = null;
      try {
        contentDb = databaseService.getContentDb();
      } catch (error) {
        console.error('[super-admin-overview] content database unavailable:', error);
      }
      const metricErrors: Record<string, string> = {};

      const countRows = async (db: any, table: any, where?: any) => {
        const query = db.select({ count: sql<number>`cast(count(*) as int)` }).from(table);
        const rows = where ? await query.where(where) : await query;
        return rows[0]?.count ?? 0;
      };

      const safeContentCount = async (key: string, table: any, where?: any): Promise<number | null> => {
        try {
          if (!contentDb) throw new Error('Content database is not configured.');
          return await countRows(contentDb, table, where);
        } catch (error) {
          metricErrors[key] = 'This metric is temporarily unavailable. Check the table, schema and database permissions.';
          console.error(`[super-admin-overview] metric ${key} failed:`, error);
          return null;
        }
      };

      let users: number | null = null;
      let elevatedAdmins: number | null = null;
      let accountMetricsError: string | null = null;
      try {
        const accountDb = databaseService.getAccountDb();
        [users, elevatedAdmins] = await Promise.all([
          countRows(accountDb, schema.users),
          countRows(accountDb, schema.users, eq(schema.users.role, 'elevated_admin')),
        ]);
      } catch (accountDbError) {
        try {
          const rest = databaseService.getAccountRestClient();
          const [userCount, elevatedAdminCount] = await Promise.all([
            rest.from('users').select('id', { count: 'exact', head: true }),
            rest.from('users').select('id', { count: 'exact', head: true }).eq('role', 'elevated_admin'),
          ]);
          if (userCount.error || elevatedAdminCount.error) throw userCount.error ?? elevatedAdminCount.error;
          users = userCount.count ?? 0;
          elevatedAdmins = elevatedAdminCount.count ?? 0;
        } catch (restError) {
          accountMetricsError = 'Account metrics are unavailable. Verify Supabase connectivity, the users table and service-role permissions.';
          metricErrors.users = accountMetricsError;
          metricErrors.elevatedAdmins = accountMetricsError;
          console.error('[super-admin-overview] account metrics failed:', accountDbError, restError);
        }
      }

      const metricEntries = await Promise.all([
        safeContentCount('communities', schema.communities),
        safeContentCount('activeCommunities', schema.communities, eq(schema.communities.status, 'active')),
        safeContentCount('groups', schema.groups),
        safeContentCount('activeGroupMemberships', schema.groupMembers, eq(schema.groupMembers.status, 'active')),
        safeContentCount('readingLogs', schema.readingLogs),
        safeContentCount('bibleTranslations', schema.bibleTranslations),
        safeContentCount('bibleVerses', schema.bibleVerses),
        safeContentCount('hymns', schema.hymns),
        safeContentCount('devotionals', schema.devotionals),
        safeContentCount('chatMessages', schema.chatMessages),
        safeContentCount('notifications', schema.notifications),
        safeContentCount('anonymousVisits', schema.auditLogs, eq(schema.auditLogs.action, 'anonymous_visit')),
      ]);

      const [
        communities, activeCommunities, groups, activeGroupMemberships,
        readingLogs, bibleTranslations, bibleVerses, hymns, devotionals,
        chatMessages, notifications, anonymousVisits,
      ] = metricEntries;

      let recentAuditEvents: Array<{
        id: number;
        actorId: string | null;
        action: string;
        resourceType: string;
        resourceId: string | null;
        occurredAt: Date;
      }> = [];
      let recentAuditEventsError: string | null = null;
      try {
        if (!contentDb) throw new Error('Content database is not configured.');
        const contentAuditEvents = await contentDb.select({
          id: schema.auditLogs.id,
          actorId: schema.auditLogs.actorId,
          action: schema.auditLogs.action,
          resourceType: schema.auditLogs.resourceType,
          resourceId: schema.auditLogs.resourceId,
          occurredAt: schema.auditLogs.occurredAt,
        }).from(schema.auditLogs)
          .where(ne(schema.auditLogs.action, 'anonymous_visit'))
          .orderBy(desc(schema.auditLogs.occurredAt))
          .limit(12);

        // Platform role changes live in Supabase's dedicated audit table;
        // merge them with content/community audit events for one timeline.
        let platformAuditEvents: typeof recentAuditEvents = [];
        try {
          const { data, error } = await databaseService.getAccountRestClient()
            .from('platform_admin_audit')
            .select('id,actor_user_id,target_user_id,action,previous_role,new_role,created_at')
            .order('created_at', { ascending: false })
            .limit(12);
          if (error) throw error;
          platformAuditEvents = (data ?? []).map((event: {
            id: number | string;
            actor_user_id: string;
            target_user_id: string;
            action: string;
            previous_role: string | null;
            new_role: string | null;
            created_at: string;
          }) => ({
            // Negative IDs avoid collisions with the content audit sequence.
            id: -Math.abs(Number(event.id)),
            actorId: event.actor_user_id,
            action: event.action,
            resourceType: event.previous_role || event.new_role
              ? `platform_user (${event.previous_role ?? 'unknown'} → ${event.new_role ?? 'unknown'})`
              : 'platform_authority',
            resourceId: event.target_user_id,
            occurredAt: new Date(event.created_at),
          }));
        } catch (platformAuditError) {
          console.warn('[super-admin-overview] platform role audit events unavailable:', platformAuditError);
        }
        recentAuditEvents = [...contentAuditEvents, ...platformAuditEvents]
          .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())
          .slice(0, 12);
      } catch (error) {
        recentAuditEventsError = 'Administrative events are temporarily unavailable. Verify the audit_logs table and database permissions.';
        console.error('[super-admin-overview] audit events failed:', error);
      }

      let schemaHealth = {
        neon: { checked: false, missingTables: [] as string[] },
        supabase: { checked: false, missingTables: [] as string[] },
      };
      try {
        schemaHealth = await databaseService.checkSchemaHealth();
      } catch (error) {
        console.error('[super-admin-overview] database schema check failed:', error);
      }

      return {
        generatedAt: new Date().toISOString(),
        metrics: {
          users,
          elevatedAdmins,
          communities,
          activeCommunities,
          groups,
          activeGroupMemberships,
          readingLogs,
          bibleTranslations,
          bibleVerses,
          hymns,
          devotionals,
          chatMessages,
          notifications,
          anonymousVisits,
        },
        metricErrors,
        accountMetricsError,
        recentAuditEvents,
        recentAuditEventsError,
        databaseHealth,
        schemaHealth,
      };
    }),

    auth: createRouter({
      me: protectedProcedure.query(async ({ ctx }) => {
        try {
          await communityService.ensureAdminRingMembership(ctx.user.id);
        } catch (error) {
          console.warn('[community] THE RING membership reconciliation failed:', error);
        }
        return { ...ctx.user, isSuperAdmin: ctx.isSuperAdmin === true };
      }),
      updateProfile: protectedProcedure
        .input(
          z.object({
            name: z.string().min(1).max(255).optional(),
            avatar: z.string().url().optional(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          return authService.updateProfile(ctx.user.id, input);
        }),
      logout: protectedProcedure.mutation(async ({ ctx }) => {
        if (ctx.res && ctx.res.setHeader) {
          ctx.res.setHeader('Set-Cookie', [
            cookie.serialize('sb-access-token', '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'lax', secure: true }),
            cookie.serialize('daily_love_token', '', { path: '/', maxAge: 0, httpOnly: true, sameSite: 'lax', secure: true }),
          ]);
        }
        return { success: true };
      }),
    }),

    bible: createRouter({
      translations: publicProcedure.query(async () => {
        return bibleService.getTranslations();
      }),
      popularTranslations: publicProcedure.query(() => {
        return bibleService.getPopularTranslations();
      }),
      books: publicProcedure.query(async () => {
        return bibleService.getBooks();
      }),
      bookById: publicProcedure
        .input(z.object({ id: z.number() }))
        .query(async ({ input }) => {
          return bibleService.getBookById(input.id);
        }),
      chapters: publicProcedure
        .input(z.object({ bookNumber: z.number() }))
        .query(async ({ input }) => {
          return bibleService.getChapters(input.bookNumber);
        }),
      verses: publicProcedure
        .input(
          z.object({
            bookNumber: z.number(),
            chapter: z.number(),
            translation: z.string().optional().default('KJV'),
          }),
        )
        .query(async ({ input }) => {
          return bibleService.getChapter(input.translation, input.bookNumber, input.chapter);
        }),
      verse: publicProcedure
        .input(
          z.object({
            bookNumber: z.number(),
            chapter: z.number(),
            verse: z.number(),
            translation: z.string().optional().default('KJV'),
          }),
        )
        .query(async ({ input }) => {
          return bibleService.getVerse(
            input.translation,
            input.bookNumber,
            input.chapter,
            input.verse,
          );
        }),
      compareVerse: publicProcedure
        .input(
          z.object({
            bookNumber: z.number(),
            chapter: z.number(),
            verse: z.number(),
            translations: z.array(z.string()).optional(),
          }),
        )
        .query(async ({ input }) => {
          return bibleService.compareVerse(
            input.bookNumber,
            input.chapter,
            input.verse,
            input.translations,
          );
        }),
      search: publicProcedure
        .input(
          z.object({
            query: z.string().min(1),
            translation: z.string().optional().default('KJV'),
          }),
        )
        .query(async ({ input }) => {
          return bibleService.search(input.translation, input.query);
        }),
      randomVerse: publicProcedure
        .input(
          z
            .object({
              translation: z.string().optional().default('KJV'),
            })
            .optional(),
        )
        .query(async ({ input }) => {
          return bibleService.getRandomVerse(input?.translation || 'KJV');
        }),
    }),

    hymns: createRouter({
      list: publicProcedure
        .input(
          z
            .object({
              search: z.string().optional(),
              category: z.string().optional(),
            })
            .optional(),
        )
        .query(async ({ input }) => {
          return hymnsService.list(input?.search, input?.category);
        }),
      byId: publicProcedure
        .input(z.object({ id: z.number() }))
        .query(async ({ input }) => {
          return hymnsService.getById(input.id);
        }),
      byNumber: publicProcedure
        .input(z.object({ hymnNumber: z.number() }))
        .query(async ({ input }) => {
          return hymnsService.getByNumber(input.hymnNumber);
        }),
      random: publicProcedure.query(async () => {
        return hymnsService.getRandom();
      }),
      categories: publicProcedure.query(async () => {
        return hymnsService.getCategories();
      }),
    }),

    devotional: createRouter({
      today: publicProcedure.input(z.object({ language: z.enum(['en', 'yo']).default('en') }).optional()).query(async ({ input }) => {
        return devotionalsService.getToday(input?.language ?? 'en');
      }),
      byId: publicProcedure
        .input(z.object({ id: z.number() }))
        .query(async ({ input }) => {
          return devotionalsService.getById(input.id);
        }),
      list: publicProcedure
        .input(
          z
            .object({
              limit: z.number().min(1).max(100).default(20),
              offset: z.number().min(0).default(0),
              language: z.enum(['en', 'yo']).default('en'),
            })
            .optional(),
        )
        .query(async ({ input }) => {
          return devotionalsService.list(input?.limit ?? 20, input?.offset ?? 0, input?.language ?? 'en');
        }),
      create: adminProcedure
        .input(
          z.object({
            title: z.string().min(1),
            language: z.enum(['en', 'yo']).default('en'),
            scripture: z.string().optional(),
            scriptureText: z.string().optional(),
            body: z.string().min(1),
            reflection: z.string().optional(),
            prayer: z.string().optional(),
            topic: z.string().max(500).optional(),
            declarationOfFaith: z.string().max(5000).optional(),
            dailyCapsule: z.string().max(5000).optional(),
            brothersKeeper: z.string().max(5000).optional(),
            dailyBibleReading: z.string().max(5000).optional(),
            otherInfo: z.string().max(5000).optional(),
            author: z.string().max(255).optional(),
            mediaUrl: z.string().url().optional(),
            isPublished: z.boolean().optional(),
            source: z.enum(['telegram', 'manual', 'api']).default('manual'),
            devotionalDate: z.date().optional(),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          const devotional = await devotionalsService.create(input);
          if (devotional) {
            await recordAdminAuditEvent(
              ctx.user.id,
              'devotional_created',
              'devotional',
              String(devotional.id),
              { language: devotional.language, isPublished: devotional.isPublished },
            );
          }
          if (devotional?.isPublished) {
            try {
              const recipientIds = await getAllAccountUserIds();
              await persistAndBroadcastNotifications(recipientIds, {
                title: `New devotional: ${devotional.title}`,
                body: devotional.scripture
                  ? `A new devotional is available. Scripture: ${devotional.scripture}`
                  : 'A new devotional is available in Daily Love for Jesus.',
                category: 'devotional',
                resourceType: 'devotional',
                resourceId: String(devotional.id),
              });
            } catch (error) {
              console.error('[devotional] Published devotional notification failed:', error);
            }
          }
          return devotional;
        }),
    }),

    telegram: createRouter({
      status: adminProcedure.query(async ({ ctx }) => {
        const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
        const channelConfigured = Boolean(process.env.TELEGRAM_CHANNEL_ID?.trim());
        const webhookSecretConfigured = Boolean(process.env.TELEGRAM_WEBHOOK_SECRET?.trim());
        const forwardedProto = String(ctx.req.headers['x-forwarded-proto'] ?? ctx.req.protocol ?? 'https').split(',')[0].trim();
        const host = String(ctx.req.headers['x-forwarded-host'] ?? ctx.req.headers.host ?? '').split(',')[0].trim();
        const expectedWebhookUrl = host ? new URL('/api/telegram/webhook', forwardedProto + '://' + host).toString() : null;
        if (!token) return { configured: false, channelConfigured, webhookSecretConfigured, canRegisterWebhook: false, reachable: false, webhookConfigured: false, webhookMatchesCurrentApi: false, pendingUpdateCount: 0, lastErrorMessage: null };
        try {
          const response = await fetch("https://api.telegram.org/bot" + token + "/getWebhookInfo", { signal: AbortSignal.timeout(8000) });
          const result = await response.json() as { ok?: boolean; description?: string; result?: { url?: string; pending_update_count?: number; last_error_message?: string } };
          if (!response.ok || result.ok !== true || !result.result) {
            return { configured: true, channelConfigured, webhookSecretConfigured, canRegisterWebhook: false, reachable: false, webhookConfigured: false, webhookMatchesCurrentApi: false, pendingUpdateCount: 0, lastErrorMessage: result.description ?? "Telegram Bot API returned an unsuccessful response." };
          }
          return { configured: true, channelConfigured, webhookSecretConfigured, canRegisterWebhook: Boolean(expectedWebhookUrl && channelConfigured && webhookSecretConfigured && result.result.url !== expectedWebhookUrl), reachable: true, webhookConfigured: Boolean(result.result.url), webhookMatchesCurrentApi: Boolean(expectedWebhookUrl && result.result.url === expectedWebhookUrl), pendingUpdateCount: result.result.pending_update_count ?? 0, lastErrorMessage: result.result.last_error_message ?? null };
        } catch {
          return { configured: true, channelConfigured, webhookSecretConfigured, canRegisterWebhook: false, reachable: false, webhookConfigured: false, webhookMatchesCurrentApi: false, pendingUpdateCount: 0, lastErrorMessage: "Could not reach the Telegram Bot API." };
        }
      }),
      registerWebhook: adminProcedure.mutation(async ({ ctx }) => {
        const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
        const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
        const channelId = process.env.TELEGRAM_CHANNEL_ID?.trim();
        if (!token || !secret || !channelId) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Configure the Telegram bot token, channel ID, and webhook secret on the server first.' });
        }
        const forwardedProto = String(ctx.req.headers['x-forwarded-proto'] ?? ctx.req.protocol ?? 'https').split(',')[0].trim();
        const host = String(ctx.req.headers['x-forwarded-host'] ?? ctx.req.headers.host ?? '').split(',')[0].trim();
        if (!host || forwardedProto !== 'https') {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Telegram webhook registration requires a public HTTPS API URL.' });
        }
        const webhookUrl = new URL('/api/telegram/webhook', forwardedProto + '://' + host).toString();
        const response = await fetch('https://api.telegram.org/bot' + token + '/setWebhook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: webhookUrl, secret_token: secret, allowed_updates: ['channel_post', 'message'], drop_pending_updates: false }),
          signal: AbortSignal.timeout(10000),
        });
        const result = await response.json() as { ok?: boolean; description?: string };
        if (!response.ok || result.ok !== true) {
          throw new TRPCError({ code: 'BAD_GATEWAY', message: result.description ?? 'Telegram rejected webhook registration.' });
        }
        return { success: true, webhookUrl };
      }),
      webhook: adminProcedure
        .input(
          z.object({
            updateId: z.number(),
            message: z
              .object({
                messageId: z.number(),
                chat: z.object({ id: z.number(), title: z.string().optional() }),
                from: z
                  .object({
                    id: z.number(),
                    firstName: z.string(),
                    username: z.string().optional(),
                  })
                  .optional(),
                text: z.string().optional(),
                caption: z.string().optional(),
                date: z.number(),
              })
              .optional(),
            channelPost: z
              .object({
                messageId: z.number(),
                chat: z.object({ id: z.number(), title: z.string().optional() }),
                text: z.string().optional(),
                caption: z.string().optional(),
                date: z.number(),
              })
              .optional(),
          }),
        )
        .mutation(async ({ input }) => {
          return telegramService.handleWebhookUpdate(input);
        }),
      messages: adminProcedure
        .input(
          z
            .object({
              limit: z.number().min(1).max(100).default(20),
              offset: z.number().min(0).default(0),
              processed: z.boolean().optional(),
            })
            .optional(),
        )
        .query(async ({ input }) => {
          return telegramService.listMessages(
            input?.limit ?? 20,
            input?.offset ?? 0,
            input?.processed,
          );
        }),
      processMessage: adminProcedure
        .input(z.object({ messageId: z.number() }))
        .mutation(async ({ input }) => {
          return telegramService.processMessage(input.messageId);
        }),
    }),

    favorite: createRouter({
      list: protectedProcedure
        .input(z.object({
          type: z.enum(['verse', 'hymn', 'devotional']).optional(),
        }))
        .query(async ({ ctx, input }) => {
          return favoritesService.list(ctx.user.id, input.type);
        }),
      add: protectedProcedure
        .input(z.object({
          type: z.enum(['verse', 'hymn', 'devotional']),
          itemId: z.number().int().positive(),
          reference: z.string().max(500).optional(),
        }))
        .mutation(async ({ ctx, input }) => {
          return favoritesService.add(ctx.user.id, input as any);
        }),
      remove: protectedProcedure
        .input(z.object({
          type: z.enum(['verse', 'hymn', 'devotional']),
          itemId: z.number().int().positive(),
        }))
        .mutation(async ({ ctx, input }) => {
          return favoritesService.remove(ctx.user.id, input.type, input.itemId);
        }),
    }),

    community: createRouter({
      myCommunities: protectedProcedure.query(async ({ ctx }) => {
        return communityService.getMyCommunities(ctx.user.id);
      }),
      listForGroupCreation: protectedProcedure.query(async ({ ctx }) => {
        return communityService.getGroupCreationCommunities(ctx.user.id);
      }),
      myGroups: protectedProcedure.query(async ({ ctx }) => {
        return communityService.getMyGroups(ctx.user.id);
      }),
      groupDetails: protectedProcedure
        .input(z.object({ groupId: z.number().int().positive() }))
        .query(async ({ ctx, input }) => {
          return communityService.getGroupDetails(ctx.user.id, input.groupId);
        }),
      teacherOverview: protectedProcedure
        .input(z.object({ groupId: z.number().int().positive() }))
        .query(async ({ ctx, input }) => {
          return communityService.getTeacherOverview(ctx.user.id, input.groupId);
        }),
      registerPushToken: protectedProcedure
        .input(
          z.object({
            token: z.string().min(10),
            platform: z.enum(['expo', 'fcm', 'apns']).default('expo'),
          }),
        )
        .mutation(async ({ ctx, input }) => {
          return communityService.registerPushToken(ctx.user.id, input.token, input.platform);
        }),
      listForRoleManagement: elevatedAdminProcedure.query(async ({ ctx }) => {
        return communityService.getAdminCommunities(ctx.user.id);
      }),
      listOwnerCandidates: elevatedAdminProcedure
        .input(z.object({ communityId: z.string().uuid() }))
        .query(async ({ ctx, input }) => {
          return communityService.getCommunityRoleCandidates(ctx.user.id, input.communityId);
        }),
      assignOwner: elevatedAdminProcedure
        .input(z.object({ communityId: z.string().uuid(), userId: z.string().uuid() }))
        .mutation(async ({ ctx, input }) => {
          const result = await communityService.assignCommunityOwner(ctx.user.id, input.communityId, input.userId);
          await communityService.ensureAllAdminRingMemberships();
          return result;
        }),
    }),
    teacherAssignment: createRouter({
      listGroups: protectedProcedure.query(async ({ ctx }) => {
        return communityService.getAdminGroups(ctx.user.id);
      }),
      listEligibleUsers: protectedProcedure
        .input(z.object({ groupId: z.number().int().positive() }))
        .query(async ({ ctx, input }) => {
          return communityService.getTeacherCandidates(ctx.user.id, input.groupId);
        }),
      assign: protectedProcedure
        .input(z.object({
          groupId: z.number().int().positive(),
          userId: z.string().uuid(),
          role: z.enum(['teacher', 'assistant_teacher']).default('teacher'),
        }))
        .mutation(async ({ ctx, input }) => {
          return communityService.assignGroupTeacher(ctx.user.id, input.groupId, input.userId, input.role);
        }),
      remove: protectedProcedure
        .input(z.object({ groupId: z.number().int().positive(), userId: z.string().uuid() }))
        .mutation(async ({ ctx, input }) => {
          return communityService.removeGroupTeacher(ctx.user.id, input.groupId, input.userId);
        }),
    }),

    gathering: buildGatheringRouter(createRouter, protectedProcedure, databaseService),
    readingJourney: buildReadingJourneyRouter(createRouter, protectedProcedure, databaseService),
  });
}

export type AppRouter = ReturnType<typeof buildAppRouter>;
