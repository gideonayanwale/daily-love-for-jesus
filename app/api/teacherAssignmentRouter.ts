import { createRouter, authedQuery } from './middleware';
import { getDb } from './queries/connection';
import { groups, communities, groupMembers, users } from '@db/schema';
import { eq, and, notInArray, inArray, asc } from 'drizzle-orm';
import { z } from 'zod';
import { communityMembers, auditLogs } from '@db/schema';
import { TRPCError } from '@trpc/server';
import { assertCommunityAdmin } from './lib/rbac';

export const teacherAssignmentRouter = createRouter({
  // ── List all active groups with their current teacher ──────────────────────
  listGroups: authedQuery.query(async ({ ctx }) => {
    const db = await getDb();
    const isPlatformAdmin = ctx.isSuperAdmin === true || ctx.user.role === 'elevated_admin';
    let managedCommunityIds: string[] | undefined;

    if (!isPlatformAdmin) {
      const managedCommunities = await db
        .select({ communityId: communityMembers.communityId })
        .from(communityMembers)
        .where(and(
          eq(communityMembers.userId, ctx.user.id),
          eq(communityMembers.status, 'active'),
          inArray(communityMembers.role, ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN']),
        ));
      managedCommunityIds = Array.from(new Set(managedCommunities.map((row) => row.communityId)));
      if (managedCommunityIds.length === 0) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not manage a community.' });
      }
    }

    const rows = await db
      .select({
        groups: {
          id: groups.id,
          name: groups.name,
        },
        communities: {
          name: communities.name,
        },
        groupMembers: {
          userId: groupMembers.userId,
          role: groupMembers.role,
        },
        users: {
          id: users.id,
          name: users.name,
          email: users.email,
        },
      })
      .from(groups)
      .innerJoin(communities, eq(groups.communityId, communities.id))
      .leftJoin(
        groupMembers,
        and(
          eq(groupMembers.groupId, groups.id),
          inArray(groupMembers.role, ['teacher', 'assistant_teacher']),
          eq(groupMembers.status, 'active')
        )
      )
      .leftJoin(users, eq(groupMembers.userId, users.id))
      .where(
        managedCommunityIds
          ? and(eq(groups.status, 'active'), eq(communities.status, 'active'), inArray(groups.communityId, managedCommunityIds))
          : and(eq(groups.status, 'active'), eq(communities.status, 'active')),
      );

    const grouped = new Map<number, {
      groupId: number;
      groupName: string;
      communityName: string;
      teachers: Array<{ userId: string; role: string; name: string | null; email: string | null }>;
    }>();
    for (const row of rows) {
      let group = grouped.get(row.groups.id);
      if (!group) {
        group = { groupId: row.groups.id, groupName: row.groups.name, communityName: row.communities.name, teachers: [] };
        grouped.set(row.groups.id, group);
      }
      if (row.users?.id) {
        group.teachers.push({
          userId: row.users.id,
          role: row.groupMembers?.role ?? 'teacher',
          name: row.users.name,
          email: row.users.email,
        });
      }
    }
    return Array.from(grouped.values()).map((group) => ({
      ...group,
      currentTeacher: group.teachers.find((teacher) => teacher.role === 'teacher') ?? null,
      assistantTeachers: group.teachers.filter((teacher) => teacher.role === 'assistant_teacher'),
    }));
  }),

  // ── List users eligible to be assigned as teacher for a group ─────────────
  listEligibleUsers: authedQuery
    .input(z.object({ groupId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();

      const group = await db.query.groups.findFirst({
        where: eq(groups.id, input.groupId),
      });

      if (!group || group.status !== 'active') {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Active group not found' });
      }
      const community = await db.query.communities.findFirst({ where: eq(communities.id, group.communityId) });
      if (!community || community.status !== 'active') {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Active community not found' });
      }
      await assertCommunityAdmin(ctx.user.id, group.communityId);

      // Get existing active teacher userIds for this group
      const existingTeachers = await db
        .select({ userId: groupMembers.userId })
        .from(groupMembers)
        .where(
          and(
            eq(groupMembers.groupId, input.groupId),
            inArray(groupMembers.role, ['teacher', 'assistant_teacher']),
            eq(groupMembers.status, 'active')
          )
        );

      const existingTeacherIds = existingTeachers.map((r) => r.userId);

      // Build base conditions for active community members
      const baseConditions = and(
        eq(communityMembers.status, 'active'),
        eq(communityMembers.communityId, group.communityId)
      );

      const rows =
        existingTeacherIds.length > 0
          ? await db
              .select({
                id: users.id,
                name: users.name,
                email: users.email,
              })
              .from(communityMembers)
              .innerJoin(users, eq(communityMembers.userId, users.id))
              .where(and(baseConditions, notInArray(users.id, existingTeacherIds)))
          : await db
              .select({
                id: users.id,
                name: users.name,
                email: users.email,
              })
              .from(communityMembers)
              .innerJoin(users, eq(communityMembers.userId, users.id))
              .where(baseConditions);

      return rows.map((row) => ({
        userId: row.id,
        name: row.name,
        email: row.email,
      }));
    }),

  // ── Assign a user as teacher of a group ───────────────────────────────────
  assign: authedQuery
    .input(z.object({
      groupId: z.number().int().positive(),
      userId: z.string().uuid(),
      role: z.enum(['teacher', 'assistant_teacher']).default('teacher'),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();

      const group = await db.query.groups.findFirst({ where: eq(groups.id, input.groupId) });
      if (!group || group.status !== 'active') throw new TRPCError({ code: 'NOT_FOUND', message: 'Active group not found' });
      const community = await db.query.communities.findFirst({ where: eq(communities.id, group.communityId) });
      if (!community || community.status !== 'active') throw new TRPCError({ code: 'NOT_FOUND', message: 'Active community not found' });
      await assertCommunityAdmin(ctx.user.id, group.communityId);
      const eligible = await db.query.communityMembers.findFirst({
        where: and(
          eq(communityMembers.communityId, group.communityId),
          eq(communityMembers.userId, input.userId),
          eq(communityMembers.status, 'active'),
        ),
      });
      if (!eligible) throw new TRPCError({ code: 'FORBIDDEN', message: 'Teacher must be an active member of the group community' });

      const existing = await db.query.groupMembers.findFirst({
        where: and(
          eq(groupMembers.groupId, input.groupId),
          eq(groupMembers.userId, input.userId)
        ),
      });

      if (input.role === 'teacher') {
        await db.update(groupMembers)
          .set({ role: 'assistant_teacher' })
          .where(and(
            eq(groupMembers.groupId, input.groupId),
            eq(groupMembers.role, 'teacher'),
            eq(groupMembers.status, 'active'),
            notInArray(groupMembers.userId, [input.userId]),
          ));
      }

      if (existing) {
        await db
          .update(groupMembers)
          .set({ role: input.role, status: 'active', invitedBy: ctx.user.id })
          .where(
            and(
              eq(groupMembers.groupId, input.groupId),
              eq(groupMembers.userId, input.userId)
            )
          );
      } else {
        await db.insert(groupMembers).values({
          groupId: input.groupId,
          userId: input.userId,
          role: input.role,
          status: 'active',
          invitedBy: ctx.user.id,
        });
      }

      await db.insert(auditLogs).values({
        actorId: ctx.user.id,
        communityId: group.communityId,
        groupId: input.groupId,
        action: 'assign_group_teacher_role',
        resourceType: 'group_member',
        resourceId: input.userId,
        metadata: { targetRole: input.role },
        occurredAt: new Date(),
      });
      return { success: true, role: input.role };
    }),

  // ── Remove teacher role from a group member ───────────────────────────────
  remove: authedQuery
    .input(z.object({ groupId: z.number().int().positive(), userId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const group = await db.query.groups.findFirst({ where: eq(groups.id, input.groupId) });
      if (!group || group.status !== 'active') {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Active group not found' });
      }
      await assertCommunityAdmin(ctx.user.id, group.communityId);

      const existing = await db.query.groupMembers.findFirst({
        where: and(eq(groupMembers.groupId, input.groupId), eq(groupMembers.userId, input.userId)),
      });
      if (!existing || existing.status !== 'active' || !['teacher', 'assistant_teacher'].includes(existing.role)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Active teacher assignment not found' });
      }

      await db
        .update(groupMembers)
        .set({ role: 'student', status: 'active' })
        .where(
          and(
            eq(groupMembers.groupId, input.groupId),
            eq(groupMembers.userId, input.userId)
          )
        );

      if (existing.role === 'teacher') {
        const nextLead = await db.select({ userId: groupMembers.userId })
          .from(groupMembers)
          .where(and(
            eq(groupMembers.groupId, input.groupId),
            eq(groupMembers.role, 'assistant_teacher'),
            eq(groupMembers.status, 'active'),
          ))
          .orderBy(asc(groupMembers.joinedAt))
          .limit(1);
        if (nextLead.length) {
          await db.update(groupMembers)
            .set({ role: 'teacher' })
            .where(and(
              eq(groupMembers.groupId, input.groupId),
              eq(groupMembers.userId, nextLead[0].userId),
            ));
        }
      }

      await db.insert(auditLogs).values({
        actorId: ctx.user.id,
        communityId: group.communityId,
        groupId: input.groupId,
        action: 'remove_group_teacher_role',
        resourceType: 'group_member',
        resourceId: input.userId,
        metadata: { previousRole: existing.role },
        occurredAt: new Date(),
      });
      return { success: true };
    }),
});
