import { z } from "zod";
import { createRouter, authedQuery, elevatedAdminQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { getSupabaseServiceRoleClient } from "./lib/supabase";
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
import { eq, and, sql, desc, notInArray, inArray } from "drizzle-orm";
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

  // ─── List Groups current user belongs to (Sunday School classes, etc.) ──────
  createGroup: authedQuery
    .input(z.object({
      communityId: z.string().uuid().optional(),
      name: z.string().trim().min(3).max(100),
      description: z.string().max(2000).optional(),
      category: z.string().trim().max(100).optional(),
      privacySetting: z.enum(["public", "private", "hidden"]).default("public"),
      onlyAdminsCanPost: z.boolean().default(false),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const accountRest = getSupabaseServiceRoleClient();

      const requesterRole = ctx.isSuperAdmin === true ? "superadmin" : ctx.user.role;
      const isPlatformOwner = requesterRole === "superadmin" || requesterRole === "elevated_admin";
      let communityId = input.communityId;

      if (!communityId && isPlatformOwner) {
        const rows = await db.select({ id: communities.id }).from(communities)
          .where(and(eq(communities.slug, "daily-love-for-jesus-platform"), eq(communities.status, "active")))
          .limit(1);
        communityId = rows[0]?.id;
      }

      if (!communityId) {
        const memberships = await db.select({ communityId: communityMembers.communityId })
          .from(communityMembers)
          .where(and(
            eq(communityMembers.userId, ctx.user.id),
            eq(communityMembers.status, "active"),
            inArray(communityMembers.role, ["COMMUNITY_OWNER", "COMMUNITY_ADMIN"]),
          ));
        const available: string[] = Array.from(new Set<string>(memberships.map((item) => String(item.communityId))));
        if (available.length === 1) communityId = available[0];
        else if (available.length > 1) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Select the community where this group should be created." });
        }
      }
      if (!communityId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You must administer an active community to create a group." });
      }

      const communityRows = await db.select({ id: communities.id, status: communities.status })
        .from(communities).where(eq(communities.id, communityId)).limit(1);
      if (!communityRows.length || communityRows[0].status !== "active") {
        throw new TRPCError({ code: "NOT_FOUND", message: "The selected community is not active." });
      }

      if (!isPlatformOwner) {
        const membership = await db.select({ role: communityMembers.role })
          .from(communityMembers)
          .where(and(
            eq(communityMembers.communityId, communityId),
            eq(communityMembers.userId, ctx.user.id),
            eq(communityMembers.status, "active"),
          )).limit(1);
        if (!["COMMUNITY_OWNER", "COMMUNITY_ADMIN"].includes(membership[0]?.role ?? "")) {
          throw new TRPCError({ code: "FORBIDDEN", message: "You can only create groups in a community you administer." });
        }
        if (input.privacySetting === "hidden") {
          throw new TRPCError({ code: "FORBIDDEN", message: "Hidden groups can only be created by Super Admins or Elevated Admins." });
        }
      }

      const currentProfile = await db.select({ id: users.id }).from(users).where(eq(users.id, ctx.user.id)).limit(1);
      if (!currentProfile.length) {
        await db.insert(users).values({
          id: ctx.user.id,
          email: ctx.user.email,
          name: ctx.user.name,
          avatar: ctx.user.avatar,
          phone: ctx.user.phone,
          whatsappNumber: ctx.user.whatsappNumber,
          role: ctx.user.role,
        }).onConflictDoNothing({ target: users.id });
      }

      const name = input.name.trim();
      const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "group"}-${crypto.randomUUID().slice(0, 8)}`;
      const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const createCode = () => {
        const random = new Uint32Array(6);
        crypto.getRandomValues(random);
        return Array.from(random, (value) => chars.charAt(value % chars.length)).join("");
      };
      let inviteCode = createCode();
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const exists = await db.select({ id: groups.id }).from(groups).where(eq(groups.inviteCode, inviteCode)).limit(1);
        if (!exists.length) break;
        inviteCode = createCode();
        if (attempt === 9) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Could not generate a unique invitation code." });
      }

      const now = new Date();
      const created = await db.transaction(async (tx) => {
        const rows = await tx.insert(groups).values({
          communityId,
          name,
          slug,
          description: input.description?.trim() || null,
          category: input.category?.trim() || "General Fellowship",
          joinMethod: "code",
          inviteCode,
          privacySetting: input.privacySetting,
          onlyAdminsCanPost: input.onlyAdminsCanPost,
          status: "active",
          createdBy: ctx.user.id,
          createdAt: now,
          updatedAt: now,
        }).returning();
        const group = rows[0];
        await tx.insert(groupMembers).values({
          groupId: group.id,
          userId: ctx.user.id,
          role: "teacher",
          status: "active",
        });
        await tx.insert(auditLogs).values({
          actorId: ctx.user.id,
          communityId,
          groupId: group.id,
          action: "create_group",
          resourceType: "group",
          resourceId: String(group.id),
          metadata: { name, privacySetting: input.privacySetting, joinMethod: "code" },
          occurredAt: now,
        });
        return group;
      });

      // Supabase REST is the Realtime/RLS mirror and remains available when
      // direct account PostgreSQL connectivity is degraded.
      let realtimeMirror: "synced" | "pending" = "synced";
      try {
        const community = await db.select().from(communities).where(eq(communities.id, communityId)).limit(1);
        if (!community[0]) throw new Error("Community mirror source not found.");
        const { error: communityError } = await accountRest.from("communities").upsert({
          id: community[0].id,
          name: community[0].name,
          slug: community[0].slug,
          description: community[0].description,
          logo: community[0].logo,
          cover_image: community[0].coverImage,
          contact_email: community[0].contactEmail,
          contact_phone: community[0].contactPhone,
          location: community[0].location,
          timezone: community[0].timezone,
          branding_settings: community[0].brandingSettings,
          join_settings: community[0].joinSettings,
          status: community[0].status,
          created_by: community[0].createdBy,
          approved_by: community[0].approvedBy,
          created_at: community[0].createdAt,
          updated_at: community[0].updatedAt,
        }, { onConflict: "id" });
        if (communityError) throw communityError;

        const { error: groupError } = await accountRest.from("groups").upsert({
          id: created.id,
          community_id: created.communityId,
          name: created.name,
          slug: created.slug,
          description: created.description,
          group_image: created.groupImage,
          category: created.category,
          join_method: created.joinMethod,
          invite_code: created.inviteCode,
          qr_code_token: created.qrCodeToken,
          privacy_setting: created.privacySetting,
          only_admins_can_post: created.onlyAdminsCanPost,
          status: created.status,
          created_by: created.createdBy,
          created_at: created.createdAt,
          updated_at: created.updatedAt,
        }, { onConflict: "id" });
        if (groupError) throw groupError;

        const { error: membershipError } = await accountRest.from("group_members").upsert({
          group_id: created.id,
          user_id: ctx.user.id,
          role: "teacher",
          status: "active",
        }, { onConflict: "group_id,user_id" });
        if (membershipError) throw membershipError;
      } catch (error) {
        realtimeMirror = "pending";
        console.error("[community] Supabase group mirror failed:", error);
      }

      return { success: true, group: created, inviteCode, realtimeMirror };
    }),

  myGroups: authedQuery.query(async ({ ctx }) => {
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
          privacySetting: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
        where: eq(groups.id, input.groupId),
      });

      if (!group || group.status !== "active") {
        throw new TRPCError({ code: "NOT_FOUND", message: "Active group not found" });
      }

      const isPlatformGroupManager = ctx.isSuperAdmin === true || ['superadmin', 'elevated_admin'].includes(ctx.user.role);
      if (group.privacySetting === 'hidden' && !isPlatformGroupManager) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This hidden group is reserved for Super Admins and Elevated Admins." });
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
      const accountRest = getSupabaseServiceRoleClient();
      const { data: target, error: targetError } = await accountRest.from("users")
        .select("id,email,name,avatar,phone,whatsapp_number,role")
        .eq("id", input.userId)
        .maybeSingle();
      if (targetError) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Target account profile could not be loaded." });
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Target user not found." });
      const mirroredTarget = await db.query.users.findFirst({ where: eq(users.id, input.userId) });
      if (!mirroredTarget) {
        await db.insert(users).values({
          id: target.id,
          email: target.email,
          name: target.name,
          avatar: target.avatar,
          phone: target.phone,
          whatsappNumber: target.whatsapp_number,
          role: target.role ?? "user",
        }).onConflictDoNothing({ target: users.id });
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

      // Mirror community ownership to Supabase REST for Realtime/RLS consumers.
      const { error: demoteError } = await accountRest.from("community_members")
        .update({ role: "MEMBER" })
        .eq("community_id", input.communityId)
        .eq("role", "COMMUNITY_OWNER")
        .neq("user_id", input.userId);
      if (demoteError) console.error("[community] Previous Supabase owner demotion failed:", demoteError);

      const { data: existingMembership, error: membershipReadError } = await accountRest
        .from("community_members").select("id")
        .eq("community_id", input.communityId)
        .eq("user_id", input.userId)
        .limit(1)
        .maybeSingle();
      if (membershipReadError) {
        console.error("[community] Supabase owner membership read failed:", membershipReadError);
      } else if (existingMembership) {
        const { error } = await accountRest.from("community_members")
          .update({ role: "COMMUNITY_OWNER", status: "active", approved_by: ctx.user.id })
          .eq("id", existingMembership.id);
        if (error) console.error("[community] Supabase owner membership update failed:", error);
      } else {
        const { error } = await accountRest.from("community_members").insert({
          community_id: input.communityId,
          user_id: input.userId,
          role: "COMMUNITY_OWNER",
          status: "active",
          invited_by: ctx.user.id,
          approved_by: ctx.user.id,
        });
        if (error) console.error("[community] Supabase owner membership insert failed:", error);
      }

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
