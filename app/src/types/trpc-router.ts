/*
 * This file is a client-side compatibility contract, not the deployed API
 * implementation. Its placeholder outputs intentionally remain permissive
 * until the NestJS router is exported as a shared, inferred AppRouter type.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { initTRPC } from "@trpc/server";
import superjson from "superjson";
import { z } from "zod";
import type { SealedLiveQuery } from "@neon/realtime/client";

type RealtimeChangeClockRow = { id: string; version: number };

const t = initTRPC.create({ transformer: superjson });

export const appRouter = t.router({
  ping: t.procedure.query(() => ({ ok: true, ts: Date.now() })),
  realtime: t.router({
    changeClock: t.procedure.query(async () => ({
      query: {} as SealedLiveQuery<RealtimeChangeClockRow>,
    })),
  }),
  activity: t.router({
    record: t.procedure.input(z.object({
      contentId: z.string().min(1).max(100),
      contentType: z.enum(["bible_chapter", "devotional", "hymn", "reading_assignment"]),
      bookNumber: z.number().int().positive().optional(),
      chapter: z.number().int().positive().optional(),
      translationCode: z.string().min(1).max(20).optional(),
      translation: z.string().min(1).max(20).optional(),
      startVerse: z.number().int().positive().optional(),
      endVerse: z.number().int().positive().optional(),
      timeSpent: z.number().int().min(1).max(86400),
      versesRead: z.number().int().min(0).max(1000).optional(),
      scrollDepth: z.number().int().min(0).max(100),
      completedAt: z.string(),
      clientLogId: z.string().min(8).max(100),
      sessionId: z.string().uuid().optional(),
    })).mutation(async () => ({ recorded: false as boolean })),
    summary: t.procedure.query(async () => ({
      totalSessions: 0, totalSeconds: 0, totalVersesRead: 0, bibleSessions: 0, devotionalSessions: 0,
      hymnSessions: 0, completedSessions: 0, completedBibleSessions: 0, completedDevotionalSessions: 0, completedHymnSessions: 0, completionPercent: 0, uniqueChapters: 0,
      uniqueBooks: 0, weekSessions: 0, monthSessions: 0, streakDays: 0, lastActivityAt: null as Date | null,
      daily: [] as Array<{ day: string; sessions: number; seconds: number }>,
      recent: [] as Array<{ sessionId: string; contentId: string; contentType: string; bookNumber: number | null; bookName: string | null; chapter: number | null; translation: string | null; translationCode: string | null; startVerse: number | null; endVerse: number | null; timeSpent: number; versesRead: number; scrollDepth: number | null; completedAt: Date }>,
    })),
  }),
  userActivity: t.router({
    list: t.procedure.input(z.object({
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
      search: z.string().max(160).optional(),
    }).optional()).query(async () => ({
      items: [] as Array<{
        id: string; name: string | null; email: string | null; role: string;
        createdAt: Date; lastSignInAt: Date; totalSessions: number; totalSeconds: number; totalVersesRead: number;
        bibleSessions: number; devotionalSessions: number; hymnSessions: number;
        completedSessions: number; completedBibleSessions: number; completedDevotionalSessions: number; completedHymnSessions: number; completionPercent: number; uniqueChapters: number;
        uniqueBooks: number; streakDays: number; weekSessions: number; monthSessions: number; lastActivityAt: Date | null;
      }>,
      total: 0,
    })),

  }),

  notifications: t.router({
    recordSecurityEvent: t.procedure.input(z.object({
      eventType: z.enum(["sign_in", "account_created"]),
    })).mutation(async () => ({ recorded: true })),
    send: t.procedure.input(z.object({
      title: z.string().min(1).max(255),
      body: z.string().min(1).max(10000),
      sendToAll: z.boolean(),
      userIds: z.array(z.string().uuid()).max(500).optional(),
      category: z.enum(["announcement", "devotional", "community", "admin_message", "reminder", "system"]).optional(),
      resourceType: z.string().max(50).optional(),
      resourceId: z.string().max(100).optional(),
    })).mutation(async () => ({ success: true, recipientCount: 0, realtimeRecipients: 0 })),

    list: t.procedure.query(async () => [] as Array<{
      id: number; title: string; body: string; category: string;
      resourceType: string | null; resourceId: string | null; isRead: boolean; createdAt: Date;
    }>),
    markRead: t.procedure.input(z.object({ id: z.number().int().positive() })).mutation(async () => ({ success: true })),
    markAllRead: t.procedure.mutation(async () => ({ success: true, updated: 0 })),
    summary: t.procedure.query(async () => ({
      items: [] as Array<{ id: number; title: string; body: string; category: string; isRead: boolean; createdAt: Date }>,
      unreadCount: 0,
      canSend: false,
    })),
    markDashboardRead: t.procedure.input(z.object({ id: z.number() })).mutation(async () => ({ success: true })),
    sendBroadcast: t.procedure.input(z.object({
      title: z.string(), body: z.string(),
      category: z.enum(['announcement', 'reminder', 'system']).optional(),
    })).mutation(async () => ({ success: true, recipientCount: 0, realtimeDelivered: false })),
  }),
  superAdminOverview: t.procedure.query(async () => ({
    generatedAt: new Date().toISOString(),
    metrics: {
      users: null as number | null, elevatedAdmins: null as number | null,
      communities: null as number | null, activeCommunities: null as number | null,
      groups: null as number | null, activeGroupMemberships: null as number | null,
      readingLogs: null as number | null, bibleTranslations: null as number | null,
      bibleVerses: null as number | null, hymns: null as number | null,
      devotionals: null as number | null, chatMessages: null as number | null,
      notifications: null as number | null, anonymousVisits: null as number | null,
    },
    metricErrors: {} as Record<string, string>,
    accountMetricsError: null as string | null,
    recentAuditEventsError: null as string | null,
    schemaHealth: {
      neon: { checked: false, missingTables: [] as string[] },
      supabase: { checked: false, missingTables: [] as string[] },
    },
    databaseHealth: {
      neon: { connected: false, latencyMs: null as number | null, error: null as string | null },
      supabase: { connected: false, latencyMs: null as number | null, error: null as string | null },
    },
    recentAuditEvents: [] as Array<{
      id: number; actorId: string | null; action: string; resourceType: string;
      resourceId: string | null; occurredAt: Date;
    }>,
  })),
  auth: t.router({
    me: t.procedure.query(() => ({} as any)),
    updateProfile: t.procedure
      .input(
        z.object({
          name: z.string().optional(),
          avatar: z.string().optional(),
        }).optional(),
      )
      .mutation(async () => ({} as any)),
    logout: t.procedure.mutation(async () => ({ success: true })),
    promoteToElevatedAdmin: t.procedure
      .input(z.object({ userId: z.string() }))
      .mutation(async () => ({ success: true })),
  }),
  bible: t.router({
    translations: t.procedure.query(async () => [] as any[]),
    popularTranslations: t.procedure.query(() => [] as any[]),
    books: t.procedure.query(async () => [] as any[]),
    bookById: t.procedure
      .input(z.object({ id: z.number() }))
      .query(async () => ({} as any)),
    chapters: t.procedure
      .input(z.object({ bookNumber: z.number() }))
      .query(async () => [] as number[]),
    verses: t.procedure
      .input(
        z.object({
          bookNumber: z.number().optional(),
          chapter: z.number().optional(),
          translation: z.string().optional(),
        }),
      )
      .query(async () => [] as any[]),
    verse: t.procedure
      .input(
        z.object({
          bookNumber: z.number().optional(),
          chapter: z.number().optional(),
          verse: z.number().optional(),
          translation: z.string().optional(),
        }),
      )
      .query(async () => ({} as any)),
    compareVerse: t.procedure
      .input(
        z.object({
          bookNumber: z.number().optional(),
          chapter: z.number().optional(),
          verse: z.number().optional(),
          translations: z.array(z.string()).optional(),
        }),
      )
      .query(async () => [] as any[]),
    search: t.procedure
      .input(
        z.object({
          query: z.string().min(1),
          translation: z.string().optional(),
        }),
      )
      .query(async () => [] as any[]),
    randomVerse: t.procedure
      .input(
        z.object({
          translation: z.string().optional(),
        }).optional(),
      )
      .query(async () => ({} as any)),
  }),
  hymns: t.router({
    list: t.procedure
      .input(
        z.object({
          search: z.string().optional(),
          category: z.string().optional(),
        }).optional(),
      )
      .query(async () => [] as any[]),
    byId: t.procedure
      .input(z.object({ id: z.number().optional() }))
      .query(async () => ({} as any)),
    byNumber: t.procedure
      .input(z.object({ hymnNumber: z.number().optional() }))
      .query(async () => ({} as any)),
    random: t.procedure.query(async () => ({} as any)),
    categories: t.procedure.query(async () => [] as string[]),
  }),
  devotional: t.router({
    today: t.procedure
      .input(z.object({ language: z.enum(["en", "yo"]).optional() }).optional())
      .query(async () => ({} as any)),
    byId: t.procedure
      .input(z.object({ id: z.number().optional() }))
      .query(async () => ({} as any)),
    list: t.procedure
      .input(
        z.object({
          limit: z.number().optional(),
          offset: z.number().optional(),
          language: z.enum(["en", "yo"]).optional(),
        }).optional(),
      )
      .query(async () => ({ items: [] as any[], total: 0 })),
    adminList: t.procedure.input(z.object({ limit: z.number().optional(), offset: z.number().optional(), language: z.enum(["en", "yo"]).optional() }).optional()).query(async () => ({ items: [] as any[], total: 0 })),
    create: t.procedure.input(z.any()).mutation(async () => ({} as any)),
    update: t.procedure
      .input(z.object({ id: z.number(), data: z.any() }))
      .mutation(async () => ({} as any)),
    delete: t.procedure
      .input(z.object({ id: z.number() }))
      .mutation(async () => ({ success: true })),
    publish: t.procedure
      .input(z.object({ id: z.number(), isPublished: z.boolean().optional() }))
      .mutation(async () => ({} as any)),
    sendToTelegram: t.procedure
      .input(z.object({ id: z.number() }))
      .mutation(async () => ({ success: true })),
  }),
  telegram: t.router({
    status: t.procedure.query(async () => ({
      configured: false,
      channelConfigured: false,
      webhookSecretConfigured: false,
      canRegisterWebhook: false,
      reachable: false,
      webhookConfigured: false,
      webhookMatchesCurrentApi: false,
      pendingUpdateCount: 0,
      lastErrorMessage: null as string | null,
    })),
    registerWebhook: t.procedure.mutation(async () => ({ success: true, webhookUrl: "" })),
    webhook: t.procedure.input(z.any()).mutation(async () => ({} as any)),
    messages: t.procedure.input(z.any()).query(async () => ({ items: [] as any[], total: 0 })),
    processMessage: t.procedure.input(z.any()).mutation(async () => ({} as any)),
    ingestPasted: t.procedure
      .input(z.object({ text: z.string() }))
      .mutation(async () => ({ devotionalId: null as number | null, messageId: 0 })),
  }),
  media: t.router({
    uploadUrl: t.procedure
      .input(z.object({ fileName: z.string(), mimeType: z.string(), folder: z.string().optional() }))
      .mutation(async () => ({ uploadUrl: '' as string, fields: {} as Record<string, string | number | boolean> })),
    archiveToSupabase: t.procedure
      .input(z.object({ cloudinaryUrl: z.string(), fileName: z.string() }))
      .mutation(async () => ({ supabaseUrl: '' as string })),
    listCloudinaryAssets: t.procedure
      .input(z.object({
        resourceType: z.enum(["image", "video", "raw"]).optional(),
        mediaKind: z.enum(["all", "audio", "video"]).optional(),
        prefix: z.string().optional(),
        nextCursor: z.string().optional(),
        maxResults: z.number().optional(),
      }))
      .query(async () => ({
        assets: [] as Array<{
          assetId: string | null;
          publicId: string;
          displayName: string;
          resourceType: string;
          format: string;
          sizeBytes: number;
          createdAt: string | null;
          secureUrl: string | null;
          folder: string | null;
          tags: string[];
          durationSeconds: number | null;
          mediaKind: string;
        }>,
        nextCursor: null as string | null,
        totalCount: null as number | null,
        resourceType: "video",
        mediaKind: "audio",
      })),
  }),
  favorite: t.router({
    list: t.procedure.input(z.any()).query(async () => [] as any[]),
    add: t.procedure.input(z.any()).mutation(async () => ({} as any)),
    remove: t.procedure.input(z.any()).mutation(async () => ({ success: true })),
  }),
  community: t.router({
    myCommunities: t.procedure.query(async () => [] as any[]),
    listForGroupCreation: t.procedure.query(async () => [] as Array<{ id: string; name: string; slug: string }>),
    myGroups: t.procedure.query(async () => [] as any[]),
    groupDetails: t.procedure.input(z.any()).query(async () => ({} as any)),
    teacherOverview: t.procedure.input(z.any()).query(async () => ({} as any)),
    registerPushToken: t.procedure.input(z.any()).mutation(async () => ({ success: true })),
    listForRoleManagement: t.procedure.query(async () => [] as Array<{
      id: string;
      name: string;
      slug: string | null;
      status: string;
      ownerUserId: string | null;
      ownerName: string | null;
      ownerEmail: string | null;
    }>),
    listOwnerCandidates: t.procedure
      .input(z.object({ communityId: z.string().uuid() }))
      .query(async () => [] as Array<{
        userId: string;
        role: string;
        name: string | null;
        email: string | null;
      }>),
    assignOwner: t.procedure
      .input(z.object({ communityId: z.string().uuid(), userId: z.string().uuid() }))
      .mutation(async () => ({ success: true, communityId: '', userId: '', role: 'COMMUNITY_OWNER' as const })),
  }),
  teacherAssignment: t.router({
    listGroups: t.procedure.query(async () => [] as Array<{
      groupId: number;
      groupName: string;
      communityName: string;
      currentTeacher: { userId: string; role: string; name: string | null; email: string | null } | null;
      assistantTeachers: Array<{ userId: string; role: string; name: string | null; email: string | null }>;
    }>),
    listEligibleUsers: t.procedure
      .input(z.object({ groupId: z.number().int().positive() }))
      .query(async () => [] as Array<{ userId: string; name: string | null; email: string | null }>),
    assign: t.procedure
      .input(z.object({
        groupId: z.number().int().positive(),
        userId: z.string().uuid(),
        role: z.enum(['teacher', 'assistant_teacher']).optional(),
      }))
      .mutation(async () => ({ success: true })),
    remove: t.procedure
      .input(z.object({ groupId: z.number().int().positive(), userId: z.string().uuid() }))
      .mutation(async () => ({ success: true })),
  }),

  gathering: t.router({
    eligibility: t.procedure.query(async () => ({ eligible: false, communityCount: 0, identityProtectionConfigured: false, canManageBoxes: false })),
    boxes: t.procedure.query(async () => [] as any[]),
    createBox: t.procedure.input(z.object({ title: z.string(), description: z.string().optional() })).mutation(async () => ({} as any)),
    setBoxStatus: t.procedure.input(z.object({ boxId: z.string(), status: z.enum(['active','closed','archived']), reason: z.string().optional() })).mutation(async () => ({ success: true })),
    threads: t.procedure.input(z.object({ boxId: z.string() })).query(async () => [] as any[]),
    createThread: t.procedure.input(z.object({ boxId: z.string(), title: z.string(), body: z.string().optional(), attachments: z.array(z.any()).optional() })).mutation(async () => ({ id: '', title: '', status: 'open' })),
    posts: t.procedure.input(z.object({ threadId: z.string() })).query(async () => [] as any[]),
    createPost: t.procedure.input(z.object({ threadId: z.string(), parentPostId: z.string().optional(), body: z.string().optional(), attachments: z.array(z.any()).optional() })).mutation(async () => ({} as any)),
    uploadSignature: t.procedure.input(z.object({ resourceType: z.enum(['image','video','raw']).optional() })).mutation(async () => ({ uploadUrl: '', publicId: '', resourceType: 'image', fields: {} as Record<string, string | number> })),
    reportPost: t.procedure.input(z.object({ postId: z.string(), reason: z.string() })).mutation(async () => ({ success: true })),
    moderate: t.procedure.input(z.object({ postId: z.string().optional(), threadId: z.string().optional(), action: z.enum(['hide','restore','lock_thread','unlock_thread']), reason: z.string() })).mutation(async () => ({ success: true, auditRecorded: true })),
  }),
  readingJourney: t.router({
    catalog: t.procedure.query(async () => [] as any[]),
    active: t.procedure.query(async () => null as any),
    start: t.procedure.input(z.object({ planId: z.string() })).mutation(async () => ({} as any)),
    pause: t.procedure.mutation(async () => ({ success: true })),
    resume: t.procedure.mutation(async () => ({ success: true })),
    completeChapter: t.procedure.input(z.object({ bookNumber: z.number(), chapter: z.number() })).mutation(async () => ({ success: true, alreadyCompleted: false })),
    analytics: t.procedure.query(async () => ({} as any)),
  }),
  anonymousLog: t.router({
    list: t.procedure
      .input(
        z.object({
          limit: z.number().optional(),
          offset: z.number().optional(),
        })
      )
      .query(async () => ({ items: [] as any[], total: 0 })),
  }),
});

export type AppRouter = typeof appRouter;
