import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, inArray } from 'drizzle-orm';
import * as schema from '@db/schema';
import type { DatabaseService } from '../../database/database.service';

function identityKeys() {
  const raw = process.env.GATHERING_IDENTITY_ENCRYPTION_KEY ?? '';
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'The Gathering identity encryption key is not configured correctly. Contributions are temporarily unavailable.',
    });
  }
  const indexKey = createHmac('sha256', key).update('daily-love:gathering:identity-index:v1').digest();
  return { key, indexKey };
}

export function assertIdentityProtectionConfigured(): void {
  identityKeys();
}

export function identityIndex(userId: string, indexKey: Buffer): string {
  return createHmac('sha256', indexKey).update(userId).digest('hex');
}

export function encryptIdentity(userId: string, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(userId, 'utf8'), cipher.final()]);
  return {
    userIdCiphertext: ciphertext.toString('base64'),
    userIdIv: iv.toString('base64'),
    userIdAuthTag: cipher.getAuthTag().toString('base64'),
  };
}

async function assertEligible(db: any, userId: string) {
  const membership = await db.select({ id: schema.communityMembers.id })
    .from(schema.communityMembers)
    .where(and(
      eq(schema.communityMembers.userId, userId),
      eq(schema.communityMembers.status, 'active'),
    ))
    .limit(1);
  if (!membership.length) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Join at least one community to access The Gathering.' });
  }
}

async function assertModerator(db: any, userId: string, isSuperAdmin: boolean, platformRole?: string) {
  if (isSuperAdmin || platformRole === 'elevated_admin') return;
  const profile = await db.select({ role: schema.users.role })
    .from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  if (profile[0]?.role === 'elevated_admin') return;
  const memberships = await db.select({ role: schema.communityMembers.role })
    .from(schema.communityMembers)
    .where(and(
      eq(schema.communityMembers.userId, userId),
      eq(schema.communityMembers.status, 'active'),
    ));
  if (memberships.some((m: { role: string }) =>
    ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN', 'COMMUNITY_MODERATOR'].includes(m.role))) return;
  throw new TRPCError({ code: 'FORBIDDEN', message: 'Authorized administrator access is required.' });
}

const attachmentSchema = z.object({
  url: z.string().url().refine((value) => {
    try { return new URL(value).hostname === 'res.cloudinary.com'; } catch { return false; }
  }, 'Attachments must be delivered by Cloudinary.'),
  publicId: z.string().min(1).max(255).startsWith('the-gathering/'),
  resourceType: z.enum(['image', 'video', 'raw']),
  mimeType: z.string().min(1).max(120),
  bytes: z.number().int().positive().max(25 * 1024 * 1024),
  format: z.string().max(20).optional(),
  version: z.number().int().positive().optional(),
});


async function broadcastGatheringEvent(threadId: string, action: string) {
  const supabaseUrl = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  if (!supabaseUrl || !serviceKey) return;
  try {
    await fetch(`${(supabaseUrl.endsWith('/') ? supabaseUrl.slice(0, -1) : supabaseUrl)}/realtime/v1/api/broadcast?private=false`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        messages: [{
          topic: `gathering:${threadId}`,
          event: 'discussion_changed',
          payload: { threadId, action },
        }],
      }),
    });
  } catch (error) {
    console.warn('[gathering] Realtime broadcast failed:', error);
  }
}

async function findThreadIdentityAlias(tx: any, threadId: string, userId: string): Promise<string | null> {
  const { indexKey } = identityKeys();
  const lookupHash = identityIndex(userId, indexKey);
  const existing = await tx.select({
    alias: schema.gatheringIdentityMappings.alias,
  }).from(schema.gatheringIdentityMappings).where(and(
    eq(schema.gatheringIdentityMappings.threadId, threadId),
    eq(schema.gatheringIdentityMappings.lookupHash, lookupHash),
  )).limit(1);
  return existing[0]?.alias as string | undefined ?? null;
}

export function isSameGatheringAuthor(
  existingAlias: string | null | undefined,
  currentAlias: string | null | undefined,
): boolean {
  return Boolean(existingAlias && currentAlias && existingAlias === currentAlias);
}

async function getThreadIdentity(tx: any, threadId: string, userId: string) {
  const { key, indexKey } = identityKeys();
  const lookupHash = identityIndex(userId, indexKey);
  const existing = await tx.select({
    alias: schema.gatheringIdentityMappings.alias,
  }).from(schema.gatheringIdentityMappings).where(and(
    eq(schema.gatheringIdentityMappings.threadId, threadId),
    eq(schema.gatheringIdentityMappings.lookupHash, lookupHash),
  )).limit(1);
  if (existing[0]) return existing[0].alias as string;

  const encrypted = encryptIdentity(userId, key);
  const alias = `Member-${randomBytes(6).toString('hex').toUpperCase()}`;
  await tx.insert(schema.gatheringIdentityMappings).values({
    threadId,
    alias,
    lookupHash,
    ...encrypted,
  }).onConflictDoNothing();
  const resolved = await tx.select({
    alias: schema.gatheringIdentityMappings.alias,
  }).from(schema.gatheringIdentityMappings).where(and(
    eq(schema.gatheringIdentityMappings.threadId, threadId),
    eq(schema.gatheringIdentityMappings.lookupHash, lookupHash),
  )).limit(1);
  if (!resolved[0]) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Unable to establish an anonymous identity.' });
  return resolved[0].alias as string;
}

function cloudinaryCredentials() {
  let cloudName = process.env.CLOUDINARY_CLOUD_NAME ?? '';
  let apiKey = process.env.CLOUDINARY_API_KEY ?? '';
  let apiSecret = process.env.CLOUDINARY_API_SECRET ?? '';
  const configuredUrl = process.env.CLOUDINARY_URL ?? '';
  if ((!cloudName || !apiKey || !apiSecret) && configuredUrl) {
    try {
      const parsed = new URL(configuredUrl);
      if (parsed.protocol === 'cloudinary:') {
        cloudName ||= parsed.hostname;
        apiKey ||= decodeURIComponent(parsed.username);
        apiSecret ||= decodeURIComponent(parsed.password);
      }
    } catch { /* Treat invalid credentials as unconfigured. */ }
  }
  if (!cloudName || !apiKey || !apiSecret) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Cloudinary media uploads are not configured.' });
  }
  return { cloudName, apiKey, apiSecret };
}


function signedCloudinaryDeliveryUrl(asset: any): string {
  const { cloudName, apiSecret } = cloudinaryCredentials();
  const extension = asset.resourceType === 'raw' || !asset.format ? '' : `.${asset.format}`;
  const path = `${asset.publicId}${extension}`;
  const digest = createHash('sha1')
    .update(`${path}${apiSecret}`)
    .digest('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
    .slice(0, 8);
  return `https://res.cloudinary.com/${cloudName}/${asset.resourceType}/authenticated/s--${digest}--/${path}`;
}

export function buildGatheringRouter(createRouter: any, protectedProcedure: any, databaseService: DatabaseService) {
  return createRouter({
    eligibility: protectedProcedure.query(async ({ ctx }: any) => {
      const db = databaseService.getDb();
      const memberships = await db.select({ id: schema.communityMembers.id, role: schema.communityMembers.role })
        .from(schema.communityMembers)
        .where(and(eq(schema.communityMembers.userId, ctx.user.id), eq(schema.communityMembers.status, 'active')));
      return {
        eligible: memberships.length > 0,
        communityCount: memberships.length,
        identityProtectionConfigured: Buffer.from(process.env.GATHERING_IDENTITY_ENCRYPTION_KEY ?? '', 'base64').length === 32,
        canManageBoxes: ctx.isSuperAdmin === true || ctx.user.role === 'elevated_admin' || memberships.some((membership: any) => ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN', 'COMMUNITY_MODERATOR'].includes(membership.role)),
      };
    }),

    boxes: protectedProcedure.query(async ({ ctx }: any) => {
      const db = databaseService.getDb();
      await assertEligible(db, ctx.user.id);
      return db.select({
        id: schema.gatheringBoxes.id,
        title: schema.gatheringBoxes.title,
        description: schema.gatheringBoxes.description,
        status: schema.gatheringBoxes.status,
        opensAt: schema.gatheringBoxes.opensAt,
        closesAt: schema.gatheringBoxes.closesAt,
        createdAt: schema.gatheringBoxes.createdAt,
      }).from(schema.gatheringBoxes)
        .where(inArray(schema.gatheringBoxes.status, ['active', 'closed']))
        .orderBy(desc(schema.gatheringBoxes.createdAt));
    }),

    createBox: protectedProcedure
      .input(z.object({
        title: z.string().trim().min(3).max(180),
        description: z.string().trim().max(3000).optional(),
        opensAt: z.date().optional(),
        closesAt: z.date().optional(),
      }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        await assertModerator(db, ctx.user.id, ctx.isSuperAdmin === true, ctx.user.role);
        if (input.opensAt && input.closesAt && input.closesAt <= input.opensAt) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'The closing date must be after the opening date.' });
        }
        const [box] = await db.insert(schema.gatheringBoxes).values({
          title: input.title,
          description: input.description ?? null,
          opensAt: input.opensAt ?? null,
          closesAt: input.closesAt ?? null,
          createdBy: ctx.user.id,
        }).returning({
          id: schema.gatheringBoxes.id,
          title: schema.gatheringBoxes.title,
          description: schema.gatheringBoxes.description,
          status: schema.gatheringBoxes.status,
        });
        return box;
      }),


    setBoxStatus: protectedProcedure
      .input(z.object({
        boxId: z.string().uuid(),
        status: z.enum(['active', 'closed', 'archived']),
        reason: z.string().trim().min(3).max(1000).optional(),
      }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        await assertModerator(db, ctx.user.id, ctx.isSuperAdmin === true, ctx.user.role);
        const [box] = await db.update(schema.gatheringBoxes)
          .set({ status: input.status, updatedAt: new Date() })
          .where(eq(schema.gatheringBoxes.id, input.boxId))
          .returning({ id: schema.gatheringBoxes.id });
        if (!box) throw new TRPCError({ code: 'NOT_FOUND', message: 'Suggestion box not found.' });
        await db.insert(schema.gatheringModerationActions).values({
          actorId: ctx.user.id,
          boxId: input.boxId,
          action: 'box_status_changed',
          reason: input.reason ?? `Suggestion box status changed to ${input.status}.`,
        });
        return { success: true };
      }),

    threads: protectedProcedure
      .input(z.object({ boxId: z.string().uuid() }))
      .query(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        return db.select({
          id: schema.gatheringThreads.id,
          boxId: schema.gatheringThreads.boxId,
          title: schema.gatheringThreads.title,
          status: schema.gatheringThreads.status,
          createdAt: schema.gatheringThreads.createdAt,
          updatedAt: schema.gatheringThreads.updatedAt,
        }).from(schema.gatheringThreads)
          .where(eq(schema.gatheringThreads.boxId, input.boxId))
          .orderBy(desc(schema.gatheringThreads.updatedAt))
          .limit(100);
      }),

    createThread: protectedProcedure
      .input(z.object({
        boxId: z.string().uuid(),
        title: z.string().trim().min(3).max(180),
        body: z.string().trim().max(10000).optional().default(''),
        attachments: z.array(attachmentSchema).max(5).default([]),
        clientMutationId: z.string().uuid().optional(),
        initialPostMutationId: z.string().uuid().optional(),
      }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        if (!input.body && input.attachments.length === 0) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Add a message or an attachment to start the discussion.' });
        }
        if (input.clientMutationId && input.initialPostMutationId) {
          const existing = await db.select({
            id: schema.gatheringThreads.id,
            title: schema.gatheringThreads.title,
            status: schema.gatheringThreads.status,
          }).from(schema.gatheringThreads).where(and(
            eq(schema.gatheringThreads.id, input.clientMutationId),
            eq(schema.gatheringThreads.boxId, input.boxId),
          )).limit(1);
          if (existing.length) {
            const [callerAlias, initialPost] = await Promise.all([
              findThreadIdentityAlias(db, existing[0].id, ctx.user.id),
              db.select({ authorAlias: schema.gatheringPosts.authorAlias })
                .from(schema.gatheringPosts)
                .where(and(
                  eq(schema.gatheringPosts.id, input.initialPostMutationId),
                  eq(schema.gatheringPosts.threadId, existing[0].id),
                )).limit(1),
            ]);
            if (!initialPost.length || !isSameGatheringAuthor(initialPost[0].authorAlias, callerAlias)) {
              throw new TRPCError({ code: 'CONFLICT', message: 'The discussion could not be confirmed for this account.' });
            }
            return { ...existing[0], deduplicated: true };
          }
        }
        const boxRows = await db.select().from(schema.gatheringBoxes)
          .where(and(eq(schema.gatheringBoxes.id, input.boxId), eq(schema.gatheringBoxes.status, 'active'))).limit(1);
        const box = boxRows[0];
        if (!box) throw new TRPCError({ code: 'NOT_FOUND', message: 'This suggestion box is not available.' });
        const now = new Date();
        if ((box.opensAt && box.opensAt > now) || (box.closesAt && box.closesAt < now)) {
          throw new TRPCError({ code: 'FORBIDDEN', message: 'This suggestion box is not currently accepting discussions.' });
        }
        const clientMutationId = input.clientMutationId as string | undefined;
        const created = await db.transaction(async (tx: any) => {
          const existing = clientMutationId
            ? await tx.select({
                id: schema.gatheringThreads.id,
                title: schema.gatheringThreads.title,
                status: schema.gatheringThreads.status,
              }).from(schema.gatheringThreads)
                .where(and(
                  eq(schema.gatheringThreads.id, clientMutationId),
                  eq(schema.gatheringThreads.boxId, input.boxId),
                )).limit(1)
            : [];
          if (existing.length) {
            const callerAlias = input.initialPostMutationId
              ? await findThreadIdentityAlias(tx, existing[0].id, ctx.user.id)
              : null;
            const initialPost = input.initialPostMutationId
              ? await tx.select({ authorAlias: schema.gatheringPosts.authorAlias })
                  .from(schema.gatheringPosts)
                  .where(and(
                    eq(schema.gatheringPosts.id, input.initialPostMutationId),
                    eq(schema.gatheringPosts.threadId, existing[0].id),
                  )).limit(1)
              : [];
            if (!initialPost.length || !isSameGatheringAuthor(initialPost[0].authorAlias, callerAlias)) {
              throw new TRPCError({ code: 'CONFLICT', message: 'The discussion could not be confirmed for this account.' });
            }
            return { ...existing[0], deduplicated: true };
          }

          const values = { boxId: input.boxId, title: input.title, ...(clientMutationId ? { id: clientMutationId } : {}) };
          const insert = tx.insert(schema.gatheringThreads).values(values);
          const inserted = clientMutationId
            ? await insert.onConflictDoNothing({ target: schema.gatheringThreads.id })
                .returning({ id: schema.gatheringThreads.id })
            : await insert.returning({ id: schema.gatheringThreads.id });
          const thread = inserted[0];
          if (!thread) {
            const concurrent = clientMutationId
              ? await tx.select({
                  id: schema.gatheringThreads.id,
                  title: schema.gatheringThreads.title,
                  status: schema.gatheringThreads.status,
                }).from(schema.gatheringThreads)
                  .where(and(
                    eq(schema.gatheringThreads.id, clientMutationId),
                    eq(schema.gatheringThreads.boxId, input.boxId),
                  )).limit(1)
              : [];
            const callerAlias = concurrent.length && input.initialPostMutationId
              ? await findThreadIdentityAlias(tx, concurrent[0].id, ctx.user.id)
              : null;
            const initialPost = concurrent.length && input.initialPostMutationId
              ? await tx.select({ authorAlias: schema.gatheringPosts.authorAlias })
                  .from(schema.gatheringPosts)
                  .where(and(
                    eq(schema.gatheringPosts.id, input.initialPostMutationId),
                    eq(schema.gatheringPosts.threadId, concurrent[0].id),
                  )).limit(1)
              : [];
            if (!concurrent.length || !initialPost.length ||
              !isSameGatheringAuthor(initialPost[0].authorAlias, callerAlias)) {
              throw new TRPCError({ code: 'CONFLICT', message: 'The discussion could not be confirmed for this account.' });
            }
            return { ...concurrent[0], deduplicated: true };
          }
          const alias = await getThreadIdentity(tx, thread.id, ctx.user.id);
          await tx.insert(schema.gatheringPosts).values({
            ...(input.initialPostMutationId ? { id: input.initialPostMutationId } : {}),
            threadId: thread.id,
            body: input.body,
            attachments: input.attachments,
            authorAlias: alias,
          });
          return { id: thread.id, title: input.title, status: 'open', deduplicated: false };
        });
        if (!created.deduplicated) await broadcastGatheringEvent(created.id, 'thread_created');
        return created;
      }),

    posts: protectedProcedure
      .input(z.object({ threadId: z.string().uuid() }))
      .query(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        const thread = await db.select({ id: schema.gatheringThreads.id })
          .from(schema.gatheringThreads).where(eq(schema.gatheringThreads.id, input.threadId)).limit(1);
        if (!thread.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'Discussion not found.' });
        const rows = await db.select({
          id: schema.gatheringPosts.id,
          parentPostId: schema.gatheringPosts.parentPostId,
          body: schema.gatheringPosts.body,
          attachments: schema.gatheringPosts.attachments,
          authorAlias: schema.gatheringPosts.authorAlias,
          createdAt: schema.gatheringPosts.createdAt,
          status: schema.gatheringPosts.status,
        }).from(schema.gatheringPosts)
          .where(and(
            eq(schema.gatheringPosts.threadId, input.threadId),
            eq(schema.gatheringPosts.status, 'visible'),
          ))
          .orderBy(schema.gatheringPosts.createdAt)
          .limit(250);
        return rows.map((post: any) => ({
          ...post,
          attachments: ((post.attachments ?? []) as any[]).map((asset) => ({
            ...asset,
            url: signedCloudinaryDeliveryUrl(asset),
          })),
        }));
      }),

    createPost: protectedProcedure
      .input(z.object({
        threadId: z.string().uuid(),
        parentPostId: z.string().uuid().optional(),
        body: z.string().trim().max(10000).optional().default(''),
        attachments: z.array(attachmentSchema).max(5).default([]),
        clientMutationId: z.string().uuid().optional(),
      }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        if (!input.body && input.attachments.length === 0) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'A reply must contain text or an attachment.' });
        }
        if (input.clientMutationId) {
          const existing = await db.select({
            id: schema.gatheringPosts.id,
            createdAt: schema.gatheringPosts.createdAt,
            authorAlias: schema.gatheringPosts.authorAlias,
          }).from(schema.gatheringPosts).where(and(
            eq(schema.gatheringPosts.id, input.clientMutationId),
            eq(schema.gatheringPosts.threadId, input.threadId),
          )).limit(1);
          if (existing.length) {
            const callerAlias = await findThreadIdentityAlias(db, input.threadId, ctx.user.id);
            if (!isSameGatheringAuthor(existing[0].authorAlias, callerAlias)) {
              throw new TRPCError({ code: 'CONFLICT', message: 'The reply could not be confirmed for this account.' });
            }
            return { ...existing[0], deduplicated: true };
          }
        }
        const threadRows = await db.select({
          id: schema.gatheringThreads.id,
          status: schema.gatheringThreads.status,
          boxId: schema.gatheringThreads.boxId,
        }).from(schema.gatheringThreads).where(eq(schema.gatheringThreads.id, input.threadId)).limit(1);
        const thread = threadRows[0];
        if (!thread) throw new TRPCError({ code: 'NOT_FOUND', message: 'Discussion not found.' });
        if (thread.status !== 'open') throw new TRPCError({ code: 'FORBIDDEN', message: 'This discussion is locked.' });
        const [boxState] = await db.select({ status: schema.gatheringBoxes.status }).from(schema.gatheringBoxes).where(eq(schema.gatheringBoxes.id, thread.boxId)).limit(1);
        if (boxState?.status !== 'active') throw new TRPCError({ code: 'FORBIDDEN', message: 'This suggestion box is closed to new contributions.' });
        if (input.parentPostId) {
          const parent = await db.select({ id: schema.gatheringPosts.id }).from(schema.gatheringPosts)
            .where(and(eq(schema.gatheringPosts.id, input.parentPostId), eq(schema.gatheringPosts.threadId, input.threadId), eq(schema.gatheringPosts.status, 'visible'))).limit(1);
          if (!parent.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'The reply target is not part of this discussion.' });
        }
        const clientMutationId = input.clientMutationId as string | undefined;
        const created = await db.transaction(async (tx: any) => {
          const existing = clientMutationId
            ? await tx.select({
                id: schema.gatheringPosts.id,
                createdAt: schema.gatheringPosts.createdAt,
                authorAlias: schema.gatheringPosts.authorAlias,
              }).from(schema.gatheringPosts)
                .where(and(
                  eq(schema.gatheringPosts.id, clientMutationId),
                  eq(schema.gatheringPosts.threadId, input.threadId),
                )).limit(1)
            : [];
          if (existing.length) {
            const callerAlias = await findThreadIdentityAlias(tx, input.threadId, ctx.user.id);
            if (!isSameGatheringAuthor(existing[0].authorAlias, callerAlias)) {
              throw new TRPCError({ code: 'CONFLICT', message: 'The reply could not be confirmed for this account.' });
            }
            return { ...existing[0], deduplicated: true };
          }

          const alias = await getThreadIdentity(tx, input.threadId, ctx.user.id);
          const values = {
            threadId: input.threadId,
            parentPostId: input.parentPostId ?? null,
            body: input.body,
            attachments: input.attachments,
            authorAlias: alias,
            ...(clientMutationId ? { id: clientMutationId } : {}),
          };
          const insert = tx.insert(schema.gatheringPosts).values(values);
          const inserted = clientMutationId
            ? await insert.onConflictDoNothing({ target: schema.gatheringPosts.id })
                .returning({ id: schema.gatheringPosts.id, createdAt: schema.gatheringPosts.createdAt })
            : await insert.returning({ id: schema.gatheringPosts.id, createdAt: schema.gatheringPosts.createdAt });
          const post = inserted[0];
          if (!post) {
            const concurrent = clientMutationId
              ? await tx.select({
                  id: schema.gatheringPosts.id,
                  createdAt: schema.gatheringPosts.createdAt,
                  authorAlias: schema.gatheringPosts.authorAlias,
                }).from(schema.gatheringPosts)
                  .where(and(
                    eq(schema.gatheringPosts.id, clientMutationId),
                    eq(schema.gatheringPosts.threadId, input.threadId),
                  )).limit(1)
              : [];
            if (!concurrent.length || !isSameGatheringAuthor(concurrent[0].authorAlias, alias)) {
              throw new TRPCError({ code: 'CONFLICT', message: 'The reply could not be confirmed for this account.' });
            }
            return { ...concurrent[0], deduplicated: true };
          }
          await tx.update(schema.gatheringThreads).set({ updatedAt: new Date() })
            .where(eq(schema.gatheringThreads.id, input.threadId));
          return { id: post.id, createdAt: post.createdAt, authorAlias: alias, deduplicated: false };
        });
        if (!created.deduplicated) await broadcastGatheringEvent(input.threadId, 'post_created');
        return created;
      }),

    uploadSignature: protectedProcedure
      .input(z.object({ resourceType: z.enum(['image', 'video', 'raw']).default('image') }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        // Do not issue upload signatures when anonymous identity protection is unavailable.
        assertIdentityProtectionConfigured();
        const cloud = cloudinaryCredentials();
        const publicId = `the-gathering/${randomBytes(18).toString('hex')}`;
        const timestamp = Math.floor(Date.now() / 1000);
        const params: Record<string, string | number | boolean> = { public_id: publicId, timestamp, type: 'authenticated', overwrite: false };
        if (input.resourceType === 'image') params.transformation = 'fl_strip_profile';
        const canonical = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join('&');
        const signature = createHash('sha1').update(canonical + cloud.apiSecret).digest('hex');
        return {
          uploadUrl: `https://api.cloudinary.com/v1_1/${cloud.cloudName}/${input.resourceType}/upload`,
          publicId,
          resourceType: input.resourceType,
          fields: { ...params, api_key: cloud.apiKey, signature },
        };
      }),

    reportPost: protectedProcedure
      .input(z.object({ postId: z.string().uuid(), reason: z.string().trim().min(3).max(1000) }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        const post = await db.select({ id: schema.gatheringPosts.id }).from(schema.gatheringPosts)
          .where(eq(schema.gatheringPosts.id, input.postId)).limit(1);
        if (!post.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'Contribution not found.' });
        await db.insert(schema.gatheringReports).values({
          postId: input.postId,
          reporterId: ctx.user.id,
          reason: input.reason,
        }).onConflictDoNothing();
        return { success: true };
      }),

    moderate: protectedProcedure
      .input(z.object({
        postId: z.string().uuid().optional(),
        threadId: z.string().uuid().optional(),
        action: z.enum(['hide', 'restore', 'lock_thread', 'unlock_thread']),
        reason: z.string().trim().min(3).max(1000),
      }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        await assertEligible(db, ctx.user.id);
        if (!input.postId && !input.threadId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'A post or discussion is required.' });
        await assertModerator(db, ctx.user.id, ctx.isSuperAdmin === true, ctx.user.role);
        if (input.action === 'lock_thread' || input.action === 'unlock_thread') {
          if (!input.threadId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'A discussion is required for this action.' });
          await db.update(schema.gatheringThreads)
            .set({ status: input.action === 'lock_thread' ? 'locked' : 'open', updatedAt: new Date() })
            .where(eq(schema.gatheringThreads.id, input.threadId));
        } else {
          if (!input.postId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'A contribution is required for this action.' });
          await db.update(schema.gatheringPosts)
            .set({ status: input.action === 'hide' ? 'hidden' : 'visible' })
            .where(eq(schema.gatheringPosts.id, input.postId));
        }
        await db.insert(schema.gatheringModerationActions).values({
          actorId: ctx.user.id,
          postId: input.postId ?? null,
          threadId: input.threadId ?? null,
          action: input.action,
          reason: input.reason,
        });
        if (input.threadId) await broadcastGatheringEvent(input.threadId, 'moderated');
        else if (input.postId) {
          const [postThread] = await db.select({ threadId: schema.gatheringPosts.threadId }).from(schema.gatheringPosts).where(eq(schema.gatheringPosts.id, input.postId)).limit(1);
          if (postThread) await broadcastGatheringEvent(postThread.threadId, 'moderated');
        }
        return { success: true, auditRecorded: true };
      }),
  });
}
