/*
 * This file is a client-side compatibility contract, not the deployed API
 * implementation. Its placeholder outputs intentionally remain permissive
 * until the NestJS router is exported as a shared, inferred AppRouter type.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { initTRPC } from "@trpc/server";
import superjson from "superjson";
import { z } from "zod";

const t = initTRPC.create({ transformer: superjson });

export const appRouter = t.router({
  ping: t.procedure.query(() => ({ ok: true, ts: Date.now() })),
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
    myGroups: t.procedure.query(async () => [] as any[]),
    groupDetails: t.procedure.input(z.any()).query(async () => ({} as any)),
    teacherOverview: t.procedure.input(z.any()).query(async () => ({} as any)),
    registerPushToken: t.procedure.input(z.any()).mutation(async () => ({ success: true })),
  }),
  teacherAssignment: t.router({
    listGroups: t.procedure.query(async () => [] as any[]),
    listEligibleUsers: t.procedure
      .input(z.object({ groupId: z.number() }))
      .query(async () => [] as any[]),
    assign: t.procedure
      .input(z.object({ groupId: z.number(), userId: z.string() }))
      .mutation(async () => ({ success: true })),
    remove: t.procedure
      .input(z.object({ groupId: z.number(), userId: z.string() }))
      .mutation(async () => ({ success: true })),
  }),

  notifications: t.router({
    summary: t.procedure.query(async () => ({
      items: [] as Array<{ id: number; title: string; body: string; category: string; isRead: boolean; createdAt: Date }>,
      unreadCount: 0,
      canSend: false,
    })),
    markRead: t.procedure.input(z.object({ id: z.number() })).mutation(async () => ({ success: true })),
    sendBroadcast: t.procedure.input(z.object({
      title: z.string(), body: z.string(),
      category: z.enum(['announcement', 'reminder', 'system']).optional(),
    })).mutation(async () => ({ success: true, recipientCount: 0, realtimeDelivered: false })),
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
