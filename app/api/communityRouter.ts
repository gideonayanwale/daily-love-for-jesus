import { z } from "zod";
import { createRouter, authedQuery, elevatedAdminQuery } from "./middleware";
import { getDb, getSupabaseDb } from "./queries/connection";
import { ensureAllAdminRingMemberships, getPlatformRole } from "./lib/admin-ring";
import { withReadingLogsDb } from "./lib/db";
import {
  communities,
  communityMembers,
  groups,
  groupMembers,
  announcements,
  readingAssignments,
  assignmentSubmissions,
  readingLogs,
  pushTokens,
  users,
  auditLogs,
} from "@db/schema";
import { eq, and, sql, desc, notInArray, inArray, asc } from "drizzle-orm";
import { assertGroupRole } from "./lib/rbac";
import { TRPCError } from "@trpc/server";

export const communityRouter = createRouter({
  // ─── List Communities current user belongs to ──────────────────────────────
  myCommunities: authedQuery.query(async ({ ctx }) => {
    const db = await getDb();
    const rows = await db
      .select({
        id: communities.id,
        name: communities.name,
        slug: communities.slug,
        description: communities.description,
        logo: communities.logo,
        coverImage: communities.coverImage,
        location: communities.location,
        role: communityMembers.role,
        status: communityMembers.status,
        joinedAt: communityMembers.joinedAt,
      })
      .from(communityMembers)
      .innerJoin(communities, eq(communityMembers.communityId, communities.id))
      .where(and(eq(communityMembers.userId, ctx.user.id), eq(communityMembers.status, "active"), eq(communities.status, "active")));

    return rows;
  }),

  // ─── Active communities where the current user may create groups ──────────
  listForGroupCreation: authedQuery.query(async ({ ctx }) => {
    const db = await getDb();
    const role = await getPlatformRole(ctx.user.id, ctx.user.role);
    if (role === "superadmin" || role === "elevated_admin") {
      return db.select({
        id: communities.id,
        name: communities.name,
        slug: communities.slug,
      }).from(communities)
        .where(eq(communities.status, "active"))
        .orderBy(asc(communities.name));
    }

    const managed = await db.select({
      id: communities.id,
      name: communities.name,
      slug: communities.slug,
    }).from(communityMembers)
      .innerJoin(communities, eq(communityMembers.communityId, communities.id))
      .where(and(
        eq(communityMembers.userId, ctx.user.id),
        eq(communityMembers.status, "active"),
        inArray(communityMembers.role, ["COMMUNITY_OWNER", "COMMUNITY_ADMIN"]),
        eq(communities.status, "active"),
      ));

    if (role !== "admin") return managed;

    const platform = await db.query.communities.findFirst({
      where: and(
        eq(communities.slug, "daily-love-for-jesus-platform"),
        eq(communities.status, "active"),
      ),
    });
    const byId = new Map(managed.map((item) => [item.id, item]));
    if (platform) byId.set(platform.id, { id: platform.id, name: platform.name, slug: platform.slug });
    return [...byId.values()].sort((left, right) => left.name.localeCompare(right.name));
  }),

  // ─── List Groups current user belongs to (Sunday School classes, etc.) ──────
  myGroups: authedQuery.query(async ({ ctx }) => {
    try {
      await ensureAdminRingMembership(ctx.user.id);
    } catch (error) {
      console.warn("[community] THE RING membership reconciliation failed:", error);
    }
    const db = await getDb();
    const rows = await db
      .select({
        id: groups.id,
        communityId: groups.communityId,
        communityName: communities.name,
        name: groups.name,
        slug: groups.slug,
        description: groups.description,
        groupImage: groups.groupImage,
        category: groups.category,
        inviteCode: sql<string | null>`case when ${groupMembers.role} in ('teacher', 'assistant_teacher') then ${groups.inviteCode} else null end`,
        role: groupMembers.role, // 'teacher' | 'student' | 'assistant_teacher'
        joinedAt: groupMembers.joinedAt,
      })
      .from(groupMembers)
      .innerJoin(groups, eq(groupMembers.groupId, groups.id))
      .innerJoin(communities, eq(groups.communityId, communities.id))
      .where(and(eq(groupMembers.userId, ctx.user.id), eq(groupMembers.status, "active"), eq(groups.status, "active"), eq(communities.status, "active")));

    return rows;
  }),

  // ─── Get Group Details with Announcements & Active Reading Assignments ─────
  groupDetails: authedQuery
    .input(z.object({ groupId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();

      // Check group existence and membership
      const membership = await db.query.groupMembers.findFirst({
        where: and(
          eq(groupMembers.groupId, input.groupId),
          eq(groupMembers.userId, ctx.user.id),
          eq(groupMembers.status, "active")
        ),
      });

      const group = await db.query.groups.findFirst({
        columns: {
          id: true,
          communityId: true,
          name: true,
          slug: true,
          description: true,
          groupImage: true,
          category: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
        where: eq(groups.id, input.groupId),
      });

      if (!group || group.status !== "active") {
        throw new TRPCError({ code: "NOT_FOUND", message: "Active group not found" });
      }

      const communityMembership = await db.query.communityMembers.findFirst({
        where: and(
          eq(communityMembers.communityId, group.communityId),
          eq(communityMembers.userId, ctx.user.id),
          eq(communityMembers.status, "active"),
        ),
      });
      const isCommunityLeader = ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(communityMembership?.role ?? '');
      const isPlatformAdmin = ctx.isSuperAdmin === true || ctx.user.role === 'elevated_admin';
      if (!membership && !isCommunityLeader && !isPlatformAdmin) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You are not an active member or administrator of this group community." });
      }

      // Fetch announcements
      const recentAnnouncements = await db
        .select({
          id: announcements.id,
          title: announcements.title,
          body: announcements.body,
          priority: announcements.priority,
          announcementType: announcements.announcementType,
          createdAt: announcements.createdAt,
          authorName: users.name,
          authorAvatar: users.avatar,
        })
        .from(announcements)
        .innerJoin(users, eq(announcements.authorId, users.id))
        .where(eq(announcements.groupId, input.groupId))
        .orderBy(desc(announcements.createdAt))
        .limit(10);

      // Fetch active reading assignments
      const activeAssignments = await db
        .select()
        .from(readingAssignments)
        .where(
          and(
            eq(readingAssignments.groupId, input.groupId),
            eq(readingAssignments.status, "published")
          )
        )
        .orderBy(desc(readingAssignments.dueDate))
        .limit(10);

      return {
        group,
        myRole: membership?.role ?? communityMembership?.role ?? (isPlatformAdmin ? ctx.user.role : null),
        announcements: recentAnnouncements,
        assignments: activeAssignments,
      };
    }),

  // ─── Teacher Dashboard Overview ───────────────────────────────────────────
  teacherOverview: authedQuery
    .input(z.object({ groupId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      // Must have teacher role
      await assertGroupRole(ctx.user.id, input.groupId, ["teacher", "assistant_teacher"]);

      const db = await getDb();

      // 1. Total student count
      const studentCountResult = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(groupMembers)
        .where(
          and(
            eq(groupMembers.groupId, input.groupId),
            eq(groupMembers.status, "active"),
            eq(groupMembers.role, "student")
          )
        );
      const totalStudents = studentCountResult[0]?.count ?? 0;

      // 2. Active students in the last 7 days
      const activeWeekResult = await withReadingLogsDb(ctx.user.id, (readingDb) =>
        readingDb
          .select({ count: sql<number>`count(distinct ${readingLogs.userId})::int` })
          .from(readingLogs)
          .where(
            and(
              eq(readingLogs.groupId, input.groupId),
              sql`${readingLogs.completedAt} >= now() - interval '7 days'`
            )
          ),
      );
      const activeThisWeek = activeWeekResult[0]?.count ?? 0;

      // 3. Current active reading assignment completion rate
      const latestAssignment = await db.query.readingAssignments.findFirst({
        where: and(
          eq(readingAssignments.groupId, input.groupId),
          eq(readingAssignments.status, "published")
        ),
        orderBy: desc(readingAssignments.dueDate),
      });

      let assignmentCompletionRate = 0;
      let completedCount = 0;

      if (latestAssignment && totalStudents > 0) {
        const completedSubs = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(assignmentSubmissions)
          .where(
            and(
              eq(assignmentSubmissions.assignmentId, latestAssignment.id),
              eq(assignmentSubmissions.status, "submitted")
            )
          );
        completedCount = completedSubs[0]?.count ?? 0;
        assignmentCompletionRate = Math.round((completedCount / totalStudents) * 100);
      }

      return {
        totalStudents,
        activeThisWeek,
        latestAssignment: latestAssignment
          ? {
              id: latestAssignment.id,
              title: latestAssignment.title,
              dueDate: latestAssignment.dueDate,
              completionRate: assignmentCompletionRate,
              completedCount,
            }
          : null,
      };
    }),

  // ─── Elevated-admin community owner management ────────────────────────────
  listForRoleManagement: elevatedAdminQuery.query(async () => {
    const db = await getDb();
    return db.select({
      id: communities.id,
      name: communities.name,
      slug: communities.slug,
      status: communities.status,
      ownerUserId: communityMembers.userId,
      ownerName: users.name,
      ownerEmail: users.email,
    })
      .from(communities)
      .leftJoin(communityMembers, and(
        eq(communityMembers.communityId, communities.id),
        eq(communityMembers.role, "COMMUNITY_OWNER"),
        eq(communityMembers.status, "active"),
      ))
      .leftJoin(users, eq(communityMembers.userId, users.id))
      .where(eq(communities.status, "active"))
      .orderBy(communities.name);
  }),

  listOwnerCandidates: elevatedAdminQuery
    .input(z.object({ communityId: z.string().uuid() }))
    .query(async ({ input }) => {
      const db = await getDb();
      const community = await db.query.communities.findFirst({
        where: and(eq(communities.id, input.communityId), eq(communities.status, "active")),
      });
      if (!community) throw new TRPCError({ code: "NOT_FOUND", message: "Active community not found." });
      return db.select({
        userId: communityMembers.userId,
        role: communityMembers.role,
        name: users.name,
        email: users.email,
      })
        .from(communityMembers)
        .innerJoin(users, eq(communityMembers.userId, users.id))
        .where(and(
          eq(communityMembers.communityId, input.communityId),
          eq(communityMembers.status, "active"),
        ))
        .orderBy(users.name);
    }),

  assignOwner: elevatedAdminQuery
    .input(z.object({ communityId: z.string().uuid(), userId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const community = await db.query.communities.findFirst({
        where: and(eq(communities.id, input.communityId), eq(communities.status, "active")),
      });
      if (!community) throw new TRPCError({ code: "NOT_FOUND", message: "Active community not found." });
      const accountDb = await getSupabaseDb();
      if (!accountDb) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Supabase account database is unavailable." });
      const target = await accountDb.query.users.findFirst({ where: eq(users.id, input.userId) });
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Target user not found." });
      const mirroredTarget = await db.query.users.findFirst({ where: eq(users.id, input.userId) });
      if (!mirroredTarget) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "The selected owner profile has not synchronized to the app database yet. Run the account sync and retry.",
        });
      }
      const existing = await db.query.communityMembers.findFirst({
        where: and(
          eq(communityMembers.communityId, input.communityId),
          eq(communityMembers.userId, input.userId),
        ),
      });
      await db.transaction(async (tx) => {
        await tx.update(communityMembers)
          .set({ role: "MEMBER" })
          .where(and(
            eq(communityMembers.communityId, input.communityId),
            eq(communityMembers.role, "COMMUNITY_OWNER"),
            notInArray(communityMembers.userId, [input.userId]),
          ));
        if (existing) {
          await tx.update(communityMembers)
            .set({ role: "COMMUNITY_OWNER", status: "active", approvedBy: ctx.user.id })
            .where(and(
              eq(communityMembers.communityId, input.communityId),
              eq(communityMembers.userId, input.userId),
            ));
        } else {
          await tx.insert(communityMembers).values({
            communityId: input.communityId,
            userId: input.userId,
            role: "COMMUNITY_OWNER",
            status: "active",
            invitedBy: ctx.user.id,
            approvedBy: ctx.user.id,
          });
        }
        await tx.insert(auditLogs).values({
          actorId: ctx.user.id,
          communityId: input.communityId,
          action: "assign_community_owner",
          resourceType: "community_member",
          resourceId: input.userId,
          metadata: { targetUserId: input.userId, targetRole: "COMMUNITY_OWNER" },
          occurredAt: new Date(),
        });
      });
      // Reconcile both the newly appointed owner and any previous owner whose
      // privileges were removed in the transaction above.
      await ensureAllAdminRingMemberships();
      return { success: true, communityId: input.communityId, userId: input.userId, role: "COMMUNITY_OWNER" as const };
    }),

  // ─── Register Mobile Push Token ───────────────────────────────────────────
  registerPushToken: authedQuery
    .input(
      z.object({
        token: z.string().min(10),
        platform: z.enum(["expo", "fcm", "apns"]).default("expo"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      await db
        .insert(pushTokens)
        .values({
          userId: ctx.user.id,
          token: input.token,
          platform: input.platform,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: pushTokens.token,
          set: {
            userId: ctx.user.id,
            platform: input.platform,
            updatedAt: new Date(),
          },
        });

      return { success: true };
    }),
});
