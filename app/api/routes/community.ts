import { Hono } from "hono";
import { z } from "zod";
import { getDb, getSupabaseDb } from "../queries/connection";
import { withReadingLogsDb } from "../lib/db";
import {
  groups,
  groupMembers,
  communities,
  communityMembers,
  readingLogs,
  announcements,
  attendanceSessions,
  attendanceRecords,
  auditLogs,
  users,
} from "@db/schema";
import { eq, and, sql, desc, inArray, asc, notInArray } from "drizzle-orm";
import { env } from "../lib/env";
import {
  authenticateRequestUser,
  assertGroupRole,
  assertGroupMember,
  AuthorizationError,
} from "../lib/rbac";
import { isCurrentSuperAdmin } from "../context";
import { sendTargetedPushNotification } from "../lib/pushNotifications";

export const communityRestRouter = new Hono();

async function getAccountProfile(userId: string) {
  const accountDb = await getSupabaseDb();
  if (!accountDb) throw new AuthorizationError("Supabase account database is unavailable.", 503);
  const profile = await accountDb.query.users.findFirst({ where: eq(users.id, userId) });
  if (!profile) throw new AuthorizationError("Registered account profile not found.", 404);
  return { accountDb, profile };
}

async function getVerifiedPlatformRole(userId: string, profileRole: string): Promise<string> {
  if (profileRole === "superadmin") {
    return await isCurrentSuperAdmin(userId) ? "superadmin" : "user";
  }
  return profileRole || "user";
}

async function requirePlatformRoles(userId: string, allowedRoles: string[]) {
  const { profile } = await getAccountProfile(userId);
  const role = await getVerifiedPlatformRole(userId, profile.role || "user");
  if (!allowedRoles.includes(role)) {
    throw new AuthorizationError("You do not have permission to perform this platform administration action.", 403);
  }
  return profile;
}

async function callPlatformAdminRpc<T = unknown>(
  functionName: "set_platform_user_role" | "transfer_platform_super_admin",
  args: Record<string, unknown>,
): Promise<T> {
  const baseUrl = env.supabaseUrl?.replace(/\/+$/, "");
  const serviceKey = env.supabaseServiceRoleKey;
  if (!baseUrl || !serviceKey) {
    throw new AuthorizationError("Supabase administrator RPC is unavailable.", 503);
  }
  const response = await fetch(`${baseUrl}/rest/v1/rpc/${functionName}`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  const responseText = await response.text();
  let payload: any = null;
  try {
    payload = responseText ? JSON.parse(responseText) : null;
  } catch {
    payload = responseText;
  }
  if (!response.ok) {
    const message = typeof payload?.message === "string"
      ? payload.message
      : typeof payload === "string" ? payload : "Platform administrator operation failed.";
    throw new AuthorizationError(message, response.status === 401 || response.status === 403 ? 403 : 400);
  }
  return payload as T;
}

async function mirrorAccountProfile(userId: string) {
  const { profile } = await getAccountProfile(userId);
  const db = await getDb();
  await db.insert(users).values(profile).onConflictDoUpdate({
    target: users.id,
    set: {
      email: profile.email,
      name: profile.name,
      avatar: profile.avatar,
      phone: profile.phone,
      whatsappNumber: profile.whatsappNumber,
      role: profile.role,
      updatedAt: profile.updatedAt,
      lastSignInAt: profile.lastSignInAt,
    },
  });
  return profile;
}

/**
 * THE RING is an existing, private administrator group. Its membership is
 * derived from Supabase platform roles and active community leadership roles.
 * This helper never creates users or changes Supabase account records.
 */
async function reconcileAdminRingMembership(userId: string): Promise<void> {
  const { profile } = await getAccountProfile(userId);
  const db = await getDb();
  const platformCommunity = await db.query.communities.findFirst({
    where: and(
      eq(communities.slug, "daily-love-for-jesus-platform"),
      eq(communities.status, "active"),
    ),
  });
  if (!platformCommunity) return;

  const ring = await db.query.groups.findFirst({
    where: and(
      eq(groups.communityId, platformCommunity.id),
      eq(groups.name, "THE RING"),
      eq(groups.status, "active"),
    ),
  });
  if (!ring) return;

  const isCurrentSuperAdminUser = profile.role === "superadmin"
    ? await isCurrentSuperAdmin(userId)
    : false;
  const isPlatformAdmin = isCurrentSuperAdminUser ||
    ["admin", "elevated_admin"].includes(profile.role || "user");
  const communityAdmin = await db.select({ id: communityMembers.id })
    .from(communityMembers)
    .where(and(
      eq(communityMembers.userId, userId),
      eq(communityMembers.status, "active"),
      inArray(communityMembers.role, ["COMMUNITY_OWNER", "COMMUNITY_ADMIN"]),
    ))
    .limit(1);
  if (!isPlatformAdmin && communityAdmin.length === 0) {
    await db.update(groupMembers)
      .set({ status: "removed" })
      .where(and(
        eq(groupMembers.groupId, ring.id),
        eq(groupMembers.userId, userId),
      ));
    return;
  }

  await mirrorAccountProfile(userId);
  await db.insert(groupMembers).values({
    groupId: ring.id,
    userId,
    role: "moderator",
    status: "active",
  }).onConflictDoUpdate({
    target: [groupMembers.groupId, groupMembers.userId],
    set: { role: "moderator", status: "active" },
  });
}

async function reconcileAllAdminRingMemberships(): Promise<void> {
  const accountDb = await getSupabaseDb();
  if (!accountDb) throw new AuthorizationError("Supabase account database is unavailable.", 503);
  const profiles = await accountDb.select({
    id: users.id,
    role: users.role,
  }).from(users);
  const db = await getDb();
  const communityAdmins = await db.select({ userId: communityMembers.userId })
    .from(communityMembers)
    .where(and(
      eq(communityMembers.status, "active"),
      inArray(communityMembers.role, ["COMMUNITY_OWNER", "COMMUNITY_ADMIN"]),
    ));
  const communityAdminIds = new Set(communityAdmins.map((item) => item.userId));
  const eligibleIds = profiles
    .filter((profile) =>
      ["admin", "elevated_admin", "superadmin"].includes(profile.role || "") ||
      communityAdminIds.has(profile.id),
    )
    .map((profile) => profile.id);

  for (const userId of eligibleIds) {
    await reconcileAdminRingMembership(userId);
  }

  // Remove stale Ring memberships for accounts that no longer hold any
  // platform or community administrator role.
  const platformCommunity = await db.query.communities.findFirst({
    where: and(
      eq(communities.slug, "daily-love-for-jesus-platform"),
      eq(communities.status, "active"),
    ),
  });
  const ring = platformCommunity
    ? await db.query.groups.findFirst({
        where: and(
          eq(groups.communityId, platformCommunity.id),
          eq(groups.name, "THE RING"),
        ),
      })
    : undefined;
  if (ring) {
    const currentAdmins = new Set(eligibleIds);
    const existingMembers = await db.select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(and(
        eq(groupMembers.groupId, ring.id),
        eq(groupMembers.status, "active"),
      ));
    for (const member of existingMembers) {
      if (!currentAdmins.has(member.userId)) {
        await reconcileAdminRingMembership(member.userId);
      }
    }
  }
}

async function syncTransferredSuperAdmins(previousId: string, nextId: string): Promise<void> {
  await Promise.all([
    mirrorAccountProfile(previousId),
    mirrorAccountProfile(nextId),
  ]);
  await Promise.all([
    reconcileAdminRingMembership(previousId),
    reconcileAdminRingMembership(nextId),
  ]);
  await reconcileAllAdminRingMemberships();
}

// ─── Input Validation Schemas ───────────────────────────────────────────────

const inviteCodeSchema = z.object({
  groupId: z.number().int().positive(),
  regenerate: z.boolean().optional().default(false),
});

const joinGroupSchema = z.object({
  inviteCode: z.string().trim().min(4).max(10),
});

const createGroupSchema = z.object({
  name: z.string().trim().min(3).max(80),
  communityId: z.string().uuid().optional(),
  category: z.string().trim().max(100).optional(),
  description: z.string().max(1500).optional(),
  privacySetting: z.enum(["public", "private"]).default("private"),
});

const readingLogItemSchema = z.object({
  contentId: z.string().min(1).max(100), // e.g. "bible:40:5", "devotional:12" or "hymn:18"
  contentType: z.enum(["bible_chapter", "devotional", "hymn", "reading_assignment"]).default("bible_chapter"),
  bookNumber: z.number().int().optional(),
  chapter: z.number().int().optional(),
  translation: z.string().trim().min(1).max(20).optional(),
  translationCode: z.string().trim().min(1).max(20).optional(),
  startVerse: z.number().int().positive().optional(),
  endVerse: z.number().int().positive().optional(),
  timeSpent: z.number().int().nonnegative().max(86400).default(0), // in seconds
  versesRead: z.number().int().min(0).max(1000).optional().default(0),
  sessionId: z.string().uuid().optional(),
  scrollDepth: z.number().int().min(0).max(100).default(100),
  completedAt: z.string().datetime(), // ISO 8601 string
  clientLogId: z.string().min(8).max(100), // unique client ID for idempotency
  groupId: z.number().int().positive().optional(),
});

const syncTrackingSchema = z.object({
  logs: z.array(readingLogItemSchema).min(1).max(100),
});

const announcementCreateSchema = z.object({
  groupId: z.number().int().positive(),
  title: z.string().trim().min(1).max(255),
  body: z.string().trim().min(1).max(10000),
  priority: z.enum(["normal", "high", "urgent"]).default("normal"),
  announcementType: z.enum(["general", "assignment", "event", "reminder"]).default("general"),
});

// Helper: Generate unique 6-digit alphanumeric code (e.g. "LF8421" or "592814")
function generateInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const randomValues = new Uint32Array(6);
  crypto.getRandomValues(randomValues);
  let result = "";
  for (let i = 0; i < 6; i++) {
    result += chars.charAt(randomValues[i] % chars.length);
  }
  return result;
}

// ─── 1. POST /groups/invite - Generate Class Invite Code ─────────────────────
communityRestRouter.post("/groups/invite", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const body = await c.req.json();
    const { groupId, regenerate } = inviteCodeSchema.parse(body);

    // Security Check: Requester must be teacher or assistant teacher
    await assertGroupRole(user.id, groupId, ["teacher", "assistant_teacher"]);

    const db = await getDb();
    const group = await db.query.groups.findFirst({
      where: eq(groups.id, groupId),
    });

    if (!group) {
      return c.json({ error: "Group not found" }, 404);
    }

    // Return existing code if available and regenerate is not requested
    if (group.inviteCode && !regenerate) {
      return c.json({
        success: true,
        groupId: group.id,
        groupName: group.name,
        inviteCode: group.inviteCode,
        joinUrl: `/join?code=${group.inviteCode}`,
      });
    }

    // Generate unique code with collision retry
    let newCode = generateInviteCode();
    let collision = true;
    let attempts = 0;

    while (collision && attempts < 10) {
      const existing = await db.query.groups.findFirst({
        where: eq(groups.inviteCode, newCode),
      });
      if (!existing) {
        collision = false;
      } else {
        newCode = generateInviteCode();
        attempts++;
      }
    }

    await db
      .update(groups)
      .set({
        inviteCode: newCode,
        updatedAt: new Date(),
      })
      .where(eq(groups.id, groupId));

    return c.json({
      success: true,
      groupId: group.id,
      groupName: group.name,
      inviteCode: newCode,
      joinUrl: `/join?code=${newCode}`,
    });
  } catch (err: any) {
    if (err instanceof AuthorizationError) {
      return c.json({ error: err.message }, err.statusCode as any);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: "Validation failed", details: (err as any).issues || (err as any).errors }, 400);
    }

    console.error("[api] /groups/invite error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── 2. POST /groups/join - Join Class using 6-Digit Code ───────────────────
communityRestRouter.post("/groups/join", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const body = await c.req.json();
    const { inviteCode } = joinGroupSchema.parse(body);

    const db = await getDb();
    const group = await db.query.groups.findFirst({
      where: eq(groups.inviteCode, inviteCode.toUpperCase()),
    });

    if (!group) {
      return c.json({ error: "Invalid invite code. Class not found." }, 404);
    }

    if (group.status !== "active") {
      return c.json({ error: "This group is no longer accepting new members." }, 400);
    }

    // Check if user is already a member
    const existingMembership = await db.query.groupMembers.findFirst({
      where: and(eq(groupMembers.groupId, group.id), eq(groupMembers.userId, user.id)),
    });

    if (existingMembership) {
      if (existingMembership.status === "active") {
        return c.json({
          success: true,
          message: "You are already a member of this group.",
          groupId: group.id,
          groupName: group.name,
          role: existingMembership.role,
        });
      }

      // Re-activate previously left membership
      await db
        .update(groupMembers)
        .set({ status: "active", joinedAt: new Date() })
        .where(eq(groupMembers.id, existingMembership.id));

      return c.json({
        success: true,
        message: "Welcome back! Group membership reactivated.",
        groupId: group.id,
        groupName: group.name,
        role: existingMembership.role,
      });
    }

    // Insert new student membership
    const [membership] = await db
      .insert(groupMembers)
      .values({
        groupId: group.id,
        userId: user.id,
        role: "student",
        status: "active",
      })
      .returning();

    try {
      const teachers = await db.select({ userId: groupMembers.userId })
        .from(groupMembers)
        .where(and(
          eq(groupMembers.groupId, group.id),
          eq(groupMembers.status, "active"),
          inArray(groupMembers.role, ["teacher", "assistant_teacher"]),
        ));
      if (teachers.length) {
        await sendTargetedPushNotification({
          userIds: teachers.map((teacher) => teacher.userId),
          groupId: group.id,
          title: `New member joined ${group.name}`,
          body: `${user.name || "A new member"} joined the group.`,
          category: "community",
          data: { resourceType: "group", resourceId: String(group.id) },
        });
      }
    } catch (notificationError) {
      console.error("[community] Could not notify group teachers about a new member:", notificationError);
    }

    return c.json({
      success: true,
      message: `Successfully joined ${group.name}!`,
      groupId: group.id,
      groupName: group.name,
      membershipId: membership.id,
      role: "student",
    });
  } catch (err: any) {
    if (err instanceof AuthorizationError) {
      return c.json({ error: err.message }, err.statusCode as any);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: "Validation failed", details: (err as any).issues || (err as any).errors }, 400);
    }

    console.error("[api] /groups/join error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── Platform administrator directory and controlled role changes ──────────

communityRestRouter.get("/admin/users", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    await requirePlatformRoles(user.id, ["superadmin", "elevated_admin"]);
    await reconcileAllAdminRingMemberships();

    const accountDb = await getSupabaseDb();
    if (!accountDb) return c.json({ error: "Supabase account database is unavailable." }, 503);
    const accountProfiles = await accountDb.select({
      id: users.id,
      name: users.name,
      email: users.email,
      avatar: users.avatar,
      phone: users.phone,
      whatsappNumber: users.whatsappNumber,
      role: users.role,
      createdAt: users.createdAt,
      lastSignInAt: users.lastSignInAt,
    }).from(users).orderBy(asc(users.name));

    const db = await getDb();
    const ids = accountProfiles.map((profile) => profile.id);
    if (ids.length === 0) return c.json([]);

    const [communityRows, groupRows] = await Promise.all([
      db.select({
        userId: communityMembers.userId,
        communityId: communities.id,
        communityName: communities.name,
        role: communityMembers.role,
        joinedAt: communityMembers.joinedAt,
      }).from(communityMembers)
        .innerJoin(communities, eq(communityMembers.communityId, communities.id))
        .where(and(
          inArray(communityMembers.userId, ids),
          eq(communityMembers.status, "active"),
        )),
      db.select({
        userId: groupMembers.userId,
        groupId: groups.id,
        groupName: groups.name,
        communityName: communities.name,
        role: groupMembers.role,
        joinedAt: groupMembers.joinedAt,
      }).from(groupMembers)
        .innerJoin(groups, eq(groupMembers.groupId, groups.id))
        .innerJoin(communities, eq(groups.communityId, communities.id))
        .where(and(
          inArray(groupMembers.userId, ids),
          eq(groupMembers.status, "active"),
        )),
    ]);

    const superAdminCandidates = accountProfiles.filter((profile) => profile.role === "superadmin");
    const authorityChecks = await Promise.all(
      superAdminCandidates.map(async (profile) => ({
        userId: profile.id,
        isCurrent: await isCurrentSuperAdmin(profile.id),
      })),
    );
    const currentSuperAdminId = authorityChecks.find((candidate) => candidate.isCurrent)?.userId ?? null;
    const directory = accountProfiles.map((profile) => ({
      ...profile,
      role: profile.role === "superadmin"
        ? (profile.id === currentSuperAdminId ? "superadmin" : "user")
        : profile.role || "user",
      communityMemberships: communityRows
        .filter((row) => row.userId === profile.id)
        .map(({ userId: _userId, ...membership }) => membership),
      groupMemberships: groupRows
        .filter((row) => row.userId === profile.id)
        .map(({ userId: _userId, ...membership }) => membership),
    }));
    return c.json(directory);
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error: error.message }, error.statusCode as any);
    console.error("[api] /admin/users error:", error);
    return c.json({ error: "Could not load the administrator directory." }, 500);
  }
});

communityRestRouter.post("/admin/elevate", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    await requirePlatformRoles(user.id, ["superadmin"]);
    const input = z.object({
      targetUserId: z.string().uuid(),
      targetRole: z.enum(["user", "admin", "elevated_admin"]),
    }).parse(await c.req.json());
    if (input.targetUserId === user.id) {
      return c.json({ error: "You cannot change your own platform role." }, 403);
    }

    const result = await callPlatformAdminRpc("set_platform_user_role", {
      p_requester_id: user.id,
      p_target_user_id: input.targetUserId,
      p_target_role: input.targetRole,
    });
    await mirrorAccountProfile(input.targetUserId);
    await reconcileAdminRingMembership(input.targetUserId);
    return c.json({ success: true, result });
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error: error.message }, error.statusCode as any);
    if (error instanceof z.ZodError) return c.json({ error: "Invalid role update request.", details: error.issues }, 400);
    console.error("[api] /admin/elevate error:", error);
    return c.json({ error: error instanceof Error ? error.message : "Platform role change failed." }, 400);
  }
});

communityRestRouter.post("/admin/super-admin/transfer", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    await requirePlatformRoles(user.id, ["superadmin"]);
    const input = z.object({ targetUserId: z.string().uuid() }).parse(await c.req.json());
    if (input.targetUserId === user.id) {
      return c.json({ error: "Choose an Elevated Admin other than the current Super Admin." }, 400);
    }

    const result = await callPlatformAdminRpc("transfer_platform_super_admin", {
      p_requester_id: user.id,
      p_target_user_id: input.targetUserId,
    });
    await syncTransferredSuperAdmins(user.id, input.targetUserId);
    return c.json({ success: true, result, message: "Super Admin authority transferred. The previous holder remains an Elevated Admin." });
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error: error.message }, error.statusCode as any);
    if (error instanceof z.ZodError) return c.json({ error: "Invalid Super Admin transfer request.", details: error.issues }, 400);
    console.error("[api] /admin/super-admin/transfer error:", error);
    return c.json({ error: error instanceof Error ? error.message : "Super Admin transfer failed." }, 400);
  }
});

communityRestRouter.get("/communities/pending", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    await requirePlatformRoles(user.id, ["superadmin", "elevated_admin"]);
    const db = await getDb();
    const rows = await db.select({
      community: communities,
      creator: {
        id: users.id,
        name: users.name,
        email: users.email,
      },
    }).from(communities)
      .leftJoin(users, eq(communities.createdBy, users.id))
      .where(eq(communities.status, "pending_approval"))
      .orderBy(desc(communities.createdAt));
    return c.json(rows);
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error: error.message }, error.statusCode as any);
    console.error("[api] /communities/pending error:", error);
    return c.json({ error: "Could not load pending communities." }, 500);
  }
});

communityRestRouter.post("/communities/:id/approve", async (c) => {
  try {
    const requester = await authenticateRequestUser(c.req.raw);
    await requirePlatformRoles(requester.id, ["superadmin", "elevated_admin"]);
    const communityId = z.string().uuid().parse(c.req.param("id"));
    const input = z.object({
      approve: z.boolean(),
      ownerUserId: z.string().uuid().optional(),
    }).parse(await c.req.json());

    const db = await getDb();
    const [community] = await db.select().from(communities)
      .where(eq(communities.id, communityId))
      .limit(1);
    if (!community) return c.json({ error: "Community not found." }, 404);
    if (community.status !== "pending_approval") {
      return c.json({ error: "Only communities awaiting approval can be approved or rejected." }, 400);
    }

    if (!input.approve) {
      const rejected = await db.transaction(async (tx) => {
        const [updated] = await tx.update(communities)
          .set({ status: "archived", approvedBy: requester.id, updatedAt: new Date() })
          .where(eq(communities.id, communityId))
          .returning();
        await tx.update(communityMembers)
          .set({ status: "removed", approvedBy: requester.id })
          .where(eq(communityMembers.communityId, communityId));
        await tx.insert(auditLogs).values({
          actorId: requester.id,
          communityId,
          action: "reject_community",
          resourceType: "community",
          resourceId: communityId,
          metadata: { previousStatus: community.status },
          occurredAt: new Date(),
        });
        return updated;
      });
      return c.json({ success: true, message: "Community rejected.", community: rejected });
    }

    const selectedOwnerId = input.ownerUserId ?? community.createdBy ?? undefined;
    if (!selectedOwnerId) return c.json({ error: "Select a registered Community Owner before approving this fellowship." }, 400);
    const ownerProfile = await mirrorAccountProfile(selectedOwnerId);
    const previousOwners = await db.select({ userId: communityMembers.userId })
      .from(communityMembers)
      .where(and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.role, "COMMUNITY_OWNER"),
        eq(communityMembers.status, "active"),
      ));

    const activated = await db.transaction(async (tx) => {
      const [updated] = await tx.update(communities)
        .set({ status: "active", approvedBy: requester.id, updatedAt: new Date() })
        .where(eq(communities.id, communityId))
        .returning();

      await tx.update(communityMembers)
        .set({ role: "MEMBER" })
        .where(and(
          eq(communityMembers.communityId, communityId),
          eq(communityMembers.role, "COMMUNITY_OWNER"),
          notInArray(communityMembers.userId, [selectedOwnerId]),
        ));

      if (community.createdBy) {
        await tx.update(communityMembers)
          .set({ role: "MEMBER", status: "active", approvedBy: requester.id })
          .where(and(
            eq(communityMembers.communityId, communityId),
            eq(communityMembers.userId, community.createdBy),
          ));
      }

      const [existing] = await tx.select({ id: communityMembers.id })
        .from(communityMembers)
        .where(and(
          eq(communityMembers.communityId, communityId),
          eq(communityMembers.userId, selectedOwnerId),
        ))
        .limit(1);
      if (existing) {
        await tx.update(communityMembers)
          .set({ role: "COMMUNITY_OWNER", status: "active", approvedBy: requester.id })
          .where(and(
            eq(communityMembers.communityId, communityId),
            eq(communityMembers.userId, selectedOwnerId),
          ));
      } else {
        await tx.insert(communityMembers).values({
          communityId,
          userId: selectedOwnerId,
          role: "COMMUNITY_OWNER",
          status: "active",
          approvedBy: requester.id,
          invitedBy: requester.id,
        });
      }

      await tx.insert(auditLogs).values({
        actorId: requester.id,
        communityId,
        action: "approve_community_assign_owner",
        resourceType: "community",
        resourceId: communityId,
        metadata: { ownerUserId: selectedOwnerId, previousStatus: community.status },
        occurredAt: new Date(),
      });
      return updated;
    });

    await Promise.all([
      reconcileAdminRingMembership(selectedOwnerId),
      ...previousOwners.filter((row) => row.userId !== selectedOwnerId).map((row) => reconcileAdminRingMembership(row.userId)),
    ]);
    return c.json({
      success: true,
      message: "Community approved and owner assigned.",
      community: activated,
      ownerUserId: selectedOwnerId,
      owner: ownerProfile,
    });
  } catch (error) {
    if (error instanceof AuthorizationError) return c.json({ error: error.message }, error.statusCode as any);
    if (error instanceof z.ZodError) return c.json({ error: "Invalid community approval request.", details: error.issues }, 400);
    console.error("[api] /communities/:id/approve error:", error);
    return c.json({ error: error instanceof Error ? error.message : "Community approval failed." }, 400);
  }
});

// ─── 3. POST /groups/create - Admin-scoped code-joinable group creation ────
communityRestRouter.post("/groups/create", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const input = createGroupSchema.parse(await c.req.json());
    const db = await getDb();
    const storedRole = user.role || "user";
    const isCurrentSuperAdminUser = await isCurrentSuperAdmin(user.id);
    const isElevatedPlatformAdmin = isCurrentSuperAdminUser || storedRole === "elevated_admin";
    const canManageAllCommunities = isElevatedPlatformAdmin;
    const requesterRole = storedRole === "superadmin" && !isCurrentSuperAdminUser ? "user" : storedRole;
    const managedRows = canManageAllCommunities ? [] : await db.select({
      communityId: communityMembers.communityId,
    }).from(communityMembers).where(and(
      eq(communityMembers.userId, user.id),
      eq(communityMembers.status, "active"),
      inArray(communityMembers.role, ["COMMUNITY_OWNER", "COMMUNITY_ADMIN"]),
    ));

    const platformCommunity = ["superadmin", "elevated_admin", "admin"].includes(requesterRole)
      ? await db.query.communities.findFirst({
          where: and(eq(communities.slug, "daily-love-for-jesus-platform"), eq(communities.status, "active")),
        })
      : undefined;

    let communityId = input.communityId;
    if (!communityId) {
      if (canManageAllCommunities || requesterRole === "admin") {
        communityId = platformCommunity?.id;
      } else if (managedRows.length === 1) {
        communityId = managedRows[0].communityId;
      } else if (managedRows.length > 1) {
        return c.json({ error: "Choose which community should own this group." }, 400);
      }
    }
    if (!communityId) return c.json({ error: "Choose an active community for this group." }, 400);

    const community = await db.query.communities.findFirst({
      where: and(eq(communities.id, communityId), eq(communities.status, "active")),
    });
    if (!community) return c.json({ error: "The selected community is not active." }, 404);
    const isPlatformCommunityForAdmin = requesterRole === "admin" && platformCommunity?.id === communityId;
    if (!canManageAllCommunities && !isPlatformCommunityForAdmin &&
        !managedRows.some((row) => row.communityId === communityId)) {
      return c.json({ error: "Admins can create groups only in the platform community or communities they manage." }, 403);
    }

    const accountDb = await getSupabaseDb();
    if (!accountDb) return c.json({ error: "Supabase account database is unavailable." }, 503);
    const profile = await accountDb.query.users.findFirst({ where: eq(users.id, user.id) });
    if (!profile) return c.json({ error: "The authenticated profile could not be loaded." }, 503);
    await db.insert(users).values(profile).onConflictDoUpdate({
      target: users.id,
      set: {
        email: profile.email,
        name: profile.name,
        avatar: profile.avatar,
        phone: profile.phone,
        whatsappNumber: profile.whatsappNumber,
        role: profile.role,
        updatedAt: profile.updatedAt,
        lastSignInAt: profile.lastSignInAt,
      },
    });

    let inviteCode = generateInviteCode();
    for (let attempt = 0; attempt < 12; attempt++) {
      const duplicate = await db.query.groups.findFirst({ where: eq(groups.inviteCode, inviteCode) });
      if (!duplicate) break;
      inviteCode = generateInviteCode();
    }
    if (await db.query.groups.findFirst({ where: eq(groups.inviteCode, inviteCode) })) {
      return c.json({ error: "A unique group join code could not be generated. Try again." }, 503);
    }

    const slugBase = input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "group";
    const slug = slugBase + "-" + crypto.randomUUID().slice(0, 8);
    const [group] = await db.transaction(async (tx) => {
      const created = await tx.insert(groups).values({
        communityId,
        name: input.name,
        slug,
        description: input.description?.trim() || null,
        category: input.category?.trim() || "General",
        joinMethod: "code",
        inviteCode,
        privacySetting: input.privacySetting,
        status: "active",
        createdBy: user.id,
      }).returning();
      await tx.insert(groupMembers).values({
        groupId: created[0].id,
        userId: user.id,
        role: "teacher",
        status: "active",
      }).onConflictDoNothing();
      await tx.insert(auditLogs).values({
        actorId: user.id,
        communityId,
        groupId: created[0].id,
        action: "create_group",
        resourceType: "group",
        resourceId: String(created[0].id),
        metadata: { name: input.name, category: input.category || "General", privacySetting: input.privacySetting },
        occurredAt: new Date(),
      });
      return created;
    });

    const communityAdmin = managedRows.length > 0;
    if (["admin", "elevated_admin"].includes(requesterRole) || isCurrentSuperAdminUser || communityAdmin) {
      const platform = await db.query.communities.findFirst({
        where: and(eq(communities.slug, "daily-love-for-jesus-platform"), eq(communities.status, "active")),
      });
      if (platform) {
        let ring = await db.query.groups.findFirst({
          where: and(eq(groups.communityId, platform.id), eq(groups.name, "THE RING")),
        });
        if (!ring) {
          const [createdRing] = await db.insert(groups).values({
            communityId: platform.id,
            name: "THE RING",
            slug: "the-ring",
            description: "Private coordination space for Daily Love for Jesus administrators.",
            category: "Admin Operations",
            joinMethod: "invite_only",
            privacySetting: "private",
            status: "active",
            createdBy: null,
          }).returning();
          ring = createdRing;
        }
        await db.insert(groupMembers).values({
          groupId: ring.id,
          userId: user.id,
          role: "moderator",
          status: "active",
        }).onConflictDoUpdate({
          target: [groupMembers.groupId, groupMembers.userId],
          set: { status: "active" },
        });
      }
    }

    return c.json({
      success: true,
      group,
      inviteCode,
      joinUrl: "/community?group=" + group.id,
    }, 201);
  } catch (err: any) {
    if (err instanceof AuthorizationError) return c.json({ error: err.message }, err.statusCode as any);
    if (err instanceof z.ZodError) return c.json({ error: "Validation failed", details: err.issues }, 400);
    console.error("[api] /groups/create error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── 4. POST /tracking/sync - Batch Offline Reading Log Ingestion ───────────

communityRestRouter.post("/tracking/sync", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const body = await c.req.json();
    const { logs } = syncTrackingSchema.parse(body);

    const syncedIds: string[] = [];
    const skippedDuplicateIds: string[] = [];

    // Validate each optional group association before opening the restricted log transaction.
    for (const log of logs) {
      if (log.groupId !== undefined) await assertGroupMember(user.id, log.groupId);
    }

    await withReadingLogsDb(user.id, async (readingDb) => {
      for (const log of logs) {
        const existing = await readingDb.query.readingLogs.findFirst({
          where: eq(readingLogs.clientLogId, log.clientLogId),
        });
        if (existing) {
          skippedDuplicateIds.push(log.clientLogId);
          continue;
        }

        const inserted = await readingDb.insert(readingLogs).values({
          userId: user.id,
          groupId: log.groupId ?? null,
          contentId: log.contentId,
          contentType: log.contentType,
          bookNumber: log.bookNumber ?? null,
          chapter: log.chapter ?? null,
          translation: log.translation ?? log.translationCode ?? null,
          translationCode: log.translationCode ?? log.translation ?? null,
          startVerse: log.startVerse ?? null,
          endVerse: log.endVerse ?? null,
          timeSpent: log.timeSpent,
          versesRead: log.versesRead ?? 0,
          sessionId: log.sessionId ?? crypto.randomUUID(),
          scrollDepth: log.scrollDepth,
          completedAt: new Date(log.completedAt),
          clientLogId: log.clientLogId,
          syncedAt: new Date(),
        }).onConflictDoNothing({ target: readingLogs.clientLogId }).returning({ id: readingLogs.id });

        if (inserted.length) syncedIds.push(log.clientLogId);
        else skippedDuplicateIds.push(log.clientLogId);
      }
    });

    return c.json({
      success: true,
      receivedCount: logs.length,
      syncedCount: syncedIds.length,
      syncedIds,
      duplicateSkippedCount: skippedDuplicateIds.length,
    });
  } catch (err: any) {
    if (err instanceof AuthorizationError) {
      return c.json({ error: err.message }, err.statusCode as any);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: "Validation failed", details: (err as any).issues || (err as any).errors }, 400);
    }

    console.error("[api] /tracking/sync error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── 4. GET /dashboard/roster - Teacher Group Roster & Streaks ───────────────
communityRestRouter.get("/dashboard/roster", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const groupIdStr = c.req.query("groupId");

    if (!groupIdStr || isNaN(parseInt(groupIdStr))) {
      return c.json({ error: "Valid groupId query parameter is required" }, 400);
    }
    const groupId = parseInt(groupIdStr);

    // Security Check: Requester must be teacher or assistant teacher in this group
    await assertGroupRole(user.id, groupId, ["teacher", "assistant_teacher"]);

    const db = await getDb();

    // 1. Fetch group details
    const group = await db.query.groups.findFirst({
      where: eq(groups.id, groupId),
    });

    if (!group) {
      return c.json({ error: "Group not found" }, 404);
    }

    // 2. Fetch all students in the group
    const studentMemberships = await db
      .select({
        id: groupMembers.id,
        userId: groupMembers.userId,
        role: groupMembers.role,
        joinedAt: groupMembers.joinedAt,
        name: users.name,
        email: users.email,
        avatar: users.avatar,
      })
      .from(groupMembers)
      .innerJoin(users, eq(groupMembers.userId, users.id))
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.status, "active"), eq(groupMembers.role, "student")))
      .orderBy(asc(users.name));

    if (studentMemberships.length === 0) {
      return c.json({
        group: { id: group.id, name: group.name, inviteCode: group.inviteCode },
        totalStudents: 0,
        students: [],
      });
    }

    const studentUserIds = studentMemberships.map((s) => s.userId);

    // Reading rows are visible here only to the authenticated teacher for this active group.
    const { readingAggregations, recentReadingDates } = await withReadingLogsDb(user.id, async (readingDb) => {
      const readingAggregations = await readingDb
        .select({
          userId: readingLogs.userId,
          totalChaptersRead: sql<number>`count(distinct ${readingLogs.contentId})::int`,
          totalTimeSpentSeconds: sql<number>`coalesce(sum(${readingLogs.timeSpent}), 0)::int`,
          lastCompletedAt: sql<string>`max(${readingLogs.completedAt})`,
        })
        .from(readingLogs)
        .where(and(inArray(readingLogs.userId, studentUserIds), eq(readingLogs.groupId, groupId)))
        .groupBy(readingLogs.userId);

      const recentReadingDates = await readingDb
        .select({
          userId: readingLogs.userId,
          readingDate: sql<string>`to_char(${readingLogs.completedAt}, 'YYYY-MM-DD')`,
        })
        .from(readingLogs)
        .where(
          and(
            inArray(readingLogs.userId, studentUserIds),
            eq(readingLogs.groupId, groupId),
            sql`${readingLogs.completedAt} >= now() - interval '60 days'`
          )
        )
        .groupBy(readingLogs.userId, sql`to_char(${readingLogs.completedAt}, 'YYYY-MM-DD')`)
        .orderBy(desc(sql`to_char(${readingLogs.completedAt}, 'YYYY-MM-DD')`));

      return { readingAggregations, recentReadingDates };
    });

    const aggMap = new Map<string, any>(readingAggregations.map((a: any) => [a.userId, a]));

    // 4. Calculate reading streaks from the RLS-scoped dates above.

    // Group dates by user
    const userDatesMap = new Map<string, Set<string>>();
    for (const row of recentReadingDates) {
      if (!userDatesMap.has(row.userId)) {
        userDatesMap.set(row.userId, new Set());
      }
      userDatesMap.get(row.userId)!.add(row.readingDate);
    }

    // Helper to calculate current active streak
    const calculateStreak = (dateSet?: Set<string>): number => {
      if (!dateSet || dateSet.size === 0) return 0;
      const today = new Date();
      let streak = 0;
      const checkDate = new Date(today);

      // Format date as YYYY-MM-DD
      const formatDate = (d: Date) => d.toISOString().split("T")[0];

      // Check if read today, or yesterday
      let dateStr = formatDate(checkDate);
      if (!dateSet.has(dateStr)) {
        // Check yesterday to keep active streak intact
        checkDate.setDate(checkDate.getDate() - 1);
        dateStr = formatDate(checkDate);
        if (!dateSet.has(dateStr)) {
          return 0; // Inactive
        }
      }

      while (dateSet.has(formatDate(checkDate))) {
        streak++;
        checkDate.setDate(checkDate.getDate() - 1);
      }

      return streak;
    };

    // 5. Build enriched student roster list
    const enrichedStudents = studentMemberships.map((student) => {
      const agg = aggMap.get(student.userId);
      const dates = userDatesMap.get(student.userId);
      const streak = calculateStreak(dates);

      return {
        userId: student.userId,
        name: student.name || "Anonymous Member",
        email: student.email,
        avatar: student.avatar,
        role: student.role,
        joinedAt: student.joinedAt,
        totalChaptersRead: agg?.totalChaptersRead ?? 0,
        totalTimeSpentMinutes: Math.round((agg?.totalTimeSpentSeconds ?? 0) / 60),
        currentStreakDays: streak,
        lastActiveAt: agg?.lastCompletedAt ?? null,
      };
    });

    return c.json({
      group: {
        id: group.id,
        name: group.name,
        category: group.category,
        inviteCode: group.inviteCode,
      },
      totalStudents: enrichedStudents.length,
      activeThisWeek: enrichedStudents.filter(
        (s) => s.lastActiveAt && new Date(s.lastActiveAt) > new Date(Date.now() - 7 * 86400000)
      ).length,
      students: enrichedStudents,
    });
  } catch (err: any) {
    if (err instanceof AuthorizationError) {
      return c.json({ error: err.message }, err.statusCode as any);
    }
    console.error("[api] /dashboard/roster error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── 5. POST /announcements - Create Announcement & Trigger Targeted Push ───
communityRestRouter.post("/announcements", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const body = await c.req.json();
    const data = announcementCreateSchema.parse(body);

    // Security Check: Must be teacher, assistant teacher, or admin to post
    await assertGroupRole(user.id, data.groupId, ["teacher", "assistant_teacher"]);

    const db = await getDb();
    const group = await db.query.groups.findFirst({
      where: eq(groups.id, data.groupId),
    });

    if (!group) {
      return c.json({ error: "Group not found" }, 404);
    }

    // 1. Insert announcement record
    const [announcement] = await db
      .insert(announcements)
      .values({
        groupId: data.groupId,
        communityId: group.communityId,
        authorId: user.id,
        title: data.title,
        body: data.body,
        priority: data.priority,
        announcementType: data.announcementType,
        pushNotificationSent: true,
        status: "published",
      })
      .returning();

    // 2. Trigger targeted push notifications to all class members
    const pushResult = await sendTargetedPushNotification({
      groupId: data.groupId,
      title: `${group.name}: ${data.title}`,
      body: data.body.substring(0, 160),
      category: "announcement",
      data: {
        announcementId: announcement.id,
        groupId: data.groupId,
        resourceType: "announcement",
      },
    });

    return c.json({
      success: true,
      message: "Announcement published and push notification dispatched.",
      announcement,
      pushDelivery: {
        recipientsReached: pushResult.recipientCount,
        devicesSent: pushResult.sent,
      },
    });
  } catch (err: any) {
    if (err instanceof AuthorizationError) {
      return c.json({ error: err.message }, err.statusCode as any);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: "Validation failed", details: (err as any).issues || (err as any).errors }, 400);
    }

    console.error("[api] /announcements error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── 6. POST /attendance/session - Create Attendance Session ─────────────────
communityRestRouter.post("/attendance/session", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const body = await c.req.json();
    const schema = z.object({
      groupId: z.number().int().positive(),
      title: z.string().trim().min(1).default("Sunday School Class"),
      sessionType: z.enum(["sunday_school", "bible_study", "prayer_meeting", "event"]).default("sunday_school"),
      sessionDate: z.string().datetime().optional(),
    });
    const data = schema.parse(body);

    await assertGroupRole(user.id, data.groupId, ["teacher", "assistant_teacher"]);

    const db = await getDb();
    const [session] = await db
      .insert(attendanceSessions)
      .values({
        groupId: data.groupId,
        title: data.title,
        sessionType: data.sessionType,
        sessionDate: data.sessionDate ? new Date(data.sessionDate) : new Date(),
        recordedBy: user.id,
      })
      .returning();

    return c.json({ success: true, session });
  } catch (err: any) {
    if (err instanceof AuthorizationError) return c.json({ error: err.message }, err.statusCode as any);
    if (err instanceof z.ZodError) return c.json({ error: "Validation failed", details: (err as any).issues || (err as any).errors }, 400);
    console.error("[api] /attendance/session error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── 7. POST /attendance/record - Mark Student Attendance ───────────────────
communityRestRouter.post("/attendance/record", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const body = await c.req.json();
    const schema = z.object({
      sessionId: z.number().int().positive(),
      records: z.array(
        z.object({
          userId: z.string().uuid(),
          status: z.enum(["present", "absent", "excused", "late"]),
          notes: z.string().optional(),
        })
      ).min(1),
    });
    const { sessionId, records } = schema.parse(body);

    const db = await getDb();
    const session = await db.query.attendanceSessions.findFirst({
      where: eq(attendanceSessions.id, sessionId),
    });
    if (!session) return c.json({ error: "Attendance session not found" }, 404);

    await assertGroupRole(user.id, session.groupId, ["teacher", "assistant_teacher"]);

    const targetStudentIds = [...new Set(records.map((record) => record.userId))];
    const validStudents = await db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(and(
        eq(groupMembers.groupId, session.groupId),
        eq(groupMembers.status, "active"),
        eq(groupMembers.role, "student"),
        inArray(groupMembers.userId, targetStudentIds),
      ));
    if (validStudents.length !== targetStudentIds.length) {
      throw new AuthorizationError("Attendance can only be recorded for active students in this group", 403);
    }

    let recordedCount = 0;
    for (const rec of records) {
      await db
        .insert(attendanceRecords)
        .values({
          sessionId,
          groupId: session.groupId,
          userId: rec.userId,
          status: rec.status,
          notes: rec.notes ?? null,
          markedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [attendanceRecords.sessionId, attendanceRecords.userId],
          set: {
            status: rec.status,
            notes: rec.notes ?? null,
            markedAt: new Date(),
          },
        });
      recordedCount++;
    }

    return c.json({ success: true, sessionId, recordsMarked: recordedCount });
  } catch (err: any) {
    if (err instanceof AuthorizationError) return c.json({ error: err.message }, err.statusCode as any);
    if (err instanceof z.ZodError) return c.json({ error: "Validation failed", details: (err as any).issues || (err as any).errors }, 400);
    console.error("[api] /attendance/record error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── 8. GET /dashboard/reports/weekly - Weekly Teacher & Admin Report ────────
communityRestRouter.get("/dashboard/reports/weekly", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const groupIdStr = c.req.query("groupId");
    if (!groupIdStr || isNaN(parseInt(groupIdStr))) {
      return c.json({ error: "Valid groupId query parameter is required" }, 400);
    }
    const groupId = parseInt(groupIdStr);

    await assertGroupRole(user.id, groupId, ["teacher", "assistant_teacher"]);

    const db = await getDb();
    const group = await db.query.groups.findFirst({ where: eq(groups.id, groupId) });
    if (!group) return c.json({ error: "Group not found" }, 404);

    // Students in group
    const students = await db
      .select({
        userId: groupMembers.userId,
        name: users.name,
        email: users.email,
        joinedAt: groupMembers.joinedAt,
      })
      .from(groupMembers)
      .innerJoin(users, eq(groupMembers.userId, users.id))
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.status, "active"), eq(groupMembers.role, "student")));

    const studentIds = students.map((s) => s.userId);

    // RLS limits these report rows to this teacher's active group membership.
    const { currentWeekLogs, previousWeekLogs } = await withReadingLogsDb(user.id, async (readingDb: any) => {
      const currentWeekLogs = studentIds.length > 0 ? await readingDb
        .select({
          userId: readingLogs.userId,
          chaptersCount: sql<number>`count(distinct ${readingLogs.contentId})::int`,
          timeSpent: sql<number>`coalesce(sum(${readingLogs.timeSpent}), 0)::int`,
        })
        .from(readingLogs)
        .where(and(inArray(readingLogs.userId, studentIds), eq(readingLogs.groupId, groupId), sql`${readingLogs.completedAt} >= now() - interval '7 days'`))
        .groupBy(readingLogs.userId) : [];

      const previousWeekLogs = studentIds.length > 0 ? await readingDb
        .select({
          chaptersCount: sql<number>`count(distinct ${readingLogs.contentId})::int`,
        })
        .from(readingLogs)
        .where(and(inArray(readingLogs.userId, studentIds), eq(readingLogs.groupId, groupId), sql`${readingLogs.completedAt} >= now() - interval '14 days' AND ${readingLogs.completedAt} < now() - interval '7 days'`)) : [];

      return { currentWeekLogs, previousWeekLogs };
    });

    const currentWeekTotalChapters = currentWeekLogs.reduce((acc, row) => acc + row.chaptersCount, 0);
    const prevWeekTotalChapters = previousWeekLogs[0]?.chaptersCount ?? 0;
    const chaptersTrendPercent = prevWeekTotalChapters > 0
      ? Math.round(((currentWeekTotalChapters - prevWeekTotalChapters) / prevWeekTotalChapters) * 100)
      : currentWeekTotalChapters > 0 ? 100 : 0;

    const logMap = new Map<string, any>(currentWeekLogs.map((l: any) => [l.userId, l]));
    const activeStudentCount = currentWeekLogs.filter((l: any) => (l as any).chaptersCount > 0).length;
    const completionRatePercent = students.length > 0
      ? Math.round((activeStudentCount / students.length) * 100)
      : 0;

    // Build CSV Export string
    const csvRows = [
      ["Student Name", "Email", "Chapters Read (7d)", "Minutes Spent", "Active Status"],
      ...students.map((s) => {
        const stats = logMap.get(s.userId);
        const mins = Math.round((stats?.timeSpent ?? 0) / 60);
        return [
          `"${s.name || "Member"}"`,
          `"${s.email || ""}"`,
          String(stats?.chaptersCount ?? 0),
          String(mins),
          (stats?.chaptersCount ?? 0) > 0 ? "Active" : "Inactive",
        ];
      }),
    ];
    const csvContent = csvRows.map((r) => r.join(",")).join("\n");

    return c.json({
      group: { id: group.id, name: group.name, category: group.category },
      reportPeriod: "Last 7 Days",
      metrics: {
        totalEnrolledStudents: students.length,
        activeStudentsThisWeek: activeStudentCount,
        readingCompletionRate: completionRatePercent,
        totalChaptersCompleted: currentWeekTotalChapters,
        previousWeekChapters: prevWeekTotalChapters,
        chaptersTrendPercent,
      },
      students: students.map((s) => ({
        ...s,
        chaptersReadThisWeek: logMap.get(s.userId)?.chaptersCount ?? 0,
        timeSpentMinutes: Math.round((logMap.get(s.userId)?.timeSpent ?? 0) / 60),
        isActiveThisWeek: (logMap.get(s.userId)?.chaptersCount ?? 0) > 0,
      })),
      csvExport: csvContent,
    });
  } catch (err: any) {
    if (err instanceof AuthorizationError) return c.json({ error: err.message }, err.statusCode as any);
    console.error("[api] /dashboard/reports/weekly error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── 9. POST /teacher/followup - Send Gentle Reminder or Note ────────────────
communityRestRouter.post("/teacher/followup", async (c) => {
  try {
    const user = await authenticateRequestUser(c.req.raw);
    const body = await c.req.json();
    const schema = z.object({
      groupId: z.number().int().positive(),
      studentId: z.string().uuid(),
      actionType: z.enum(["reminder_sent", "note_added"]),
      message: z.string().trim().max(500).optional(),
    });
    const data = schema.parse(body);

    await assertGroupRole(user.id, data.groupId, ["teacher", "assistant_teacher"]);

    const db = await getDb();
    const group = await db.query.groups.findFirst({ where: eq(groups.id, data.groupId) });
    if (!group) return c.json({ error: "Group not found" }, 404);
    const studentMembership = await db.query.groupMembers.findFirst({
      where: and(
        eq(groupMembers.groupId, data.groupId),
        eq(groupMembers.userId, data.studentId),
        eq(groupMembers.status, "active"),
        eq(groupMembers.role, "student"),
      ),
    });
    if (!studentMembership) {
      throw new AuthorizationError("Follow-up target must be an active student in this group", 403);
    }

    if (data.actionType === "reminder_sent") {
      const reminderText = data.message || `Gentle reminder from your ${group?.name ?? "Sunday School"} teacher: Don't forget this week's Bible reading!`;

      // Dispatch gentle targeted push notification
      await sendTargetedPushNotification({
        userIds: [data.studentId],
        groupId: data.groupId,
        title: `${group?.name ?? "Class"} Reading Reminder`,
        body: reminderText,
        category: "reminder",
        data: { groupId: data.groupId, resourceType: "reading_reminder" },
      });
    }

    // Record audit log
    await db.insert(auditLogs).values({
      communityId: group?.communityId,
      groupId: data.groupId,
      actorId: user.id,
      action: data.actionType,
      resourceType: "member",
      resourceId: data.studentId,
      metadata: { message: data.message ?? null },
      occurredAt: new Date(),
    });

    return c.json({ success: true, message: "Follow-up processed successfully." });
  } catch (err: any) {
    if (err instanceof AuthorizationError) return c.json({ error: err.message }, err.statusCode as any);
    if (err instanceof z.ZodError) return c.json({ error: "Validation failed", details: (err as any).issues || (err as any).errors }, 400);
    console.error("[api] /teacher/followup error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});
