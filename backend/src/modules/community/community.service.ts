import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as schema from '@db/schema';
import { eq, and, or, sql, desc, inArray, notInArray, asc } from 'drizzle-orm';
import { isConfiguredSuperAdmin } from '../../common/guards/super-admin-identity';

export interface SendPushOptions {
  userIds?: string[];
  groupId?: number;
  title: string;
  body: string;
  data?: Record<string, any>;
  category?: string;
}

export interface ReadingLogItemDto {
  contentId: string;
  contentType?: 'bible_chapter' | 'devotional' | 'hymn' | 'reading_assignment';
  bookNumber?: number;
  chapter?: number;
  translation?: string;
  startVerse?: number;
  endVerse?: number;
  timeSpent?: number;
  versesRead?: number;
  scrollDepth?: number;
  completedAt: string;
  clientLogId: string;
  sessionId?: string;
  groupId?: number;
}

@Injectable()
export class CommunityService {
  private readonly logger = new Logger(CommunityService.name);

  constructor(
    private readonly dbService: DatabaseService,
    private readonly configService: ConfigService,
  ) {}

  // ─── Push Notifications Dispatcher ──────────────────────────────────────────
  async sendPushNotification(options: SendPushOptions) {
    const db = this.dbService.getDb();
    let recipientIds = options.userIds ?? [];

    if (options.groupId && recipientIds.length === 0) {
      const members = await db
        .select({ userId: schema.groupMembers.userId })
        .from(schema.groupMembers)
        .where(
          and(
            eq(schema.groupMembers.groupId, options.groupId),
            eq(schema.groupMembers.status, 'active'),
          ),
        );
      recipientIds = members.map((m: any) => m.userId);
    }

    recipientIds = [...new Set(recipientIds)];
    if (recipientIds.length === 0) {
      return { sent: 0, recipientCount: 0 };
    }

    // 1. Record in-app notifications
    const rows = recipientIds.map((userId) => ({
      userId,
      groupId: options.groupId ?? null,
      title: options.title,
      body: options.body,
      category: options.category ?? 'announcement',
      resourceType: options.data?.resourceType ?? 'group',
      resourceId: options.data?.resourceId ? String(options.data.resourceId) : null,
      isRead: false,
    }));

    let notificationsStored = false;
    try {
      for (let offset = 0; offset < rows.length; offset += 500) {
        await db.insert(schema.notifications).values(rows.slice(offset, offset + 500));
      }
      notificationsStored = true;
    } catch (err: any) {
      this.logger.error(`Failed to record in-app notifications: ${err.message}`);
    }

    const supabaseUrl = (this.configService.get<string>('SUPABASE_URL') || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const serviceRoleKey = this.configService.get<string>('SUPABASE_SERVICE_ROLE_KEY') || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (notificationsStored && supabaseUrl && serviceRoleKey) {
      for (let offset = 0; offset < recipientIds.length; offset += 100) {
        const messages = recipientIds.slice(offset, offset + 100).map((userId) => ({
          topic: `user-notifications:${userId}`,
          event: 'notification_created',
          payload: { category: options.category ?? 'announcement' },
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
          if (!response.ok) this.logger.warn(`Realtime notification broadcast failed: ${response.status}`);
        } catch (error: any) {
          this.logger.warn(`Realtime notification broadcast error: ${error.message}`);
        }
      }
    }

    // 2. Fetch tokens
    const tokens = await db
      .select({ token: schema.pushTokens.token, platform: schema.pushTokens.platform })
      .from(schema.pushTokens)
      .where(and(inArray(schema.pushTokens.userId, recipientIds), eq(schema.pushTokens.platform, 'expo')));

    if (tokens.length === 0) {
      return { sent: 0, recipientCount: recipientIds.length };
    }

    // 3. Dispatch to Expo
    const uniqueTokens = [...new Set(tokens.map((token: { token: string }) => token.token))];
    const messages = uniqueTokens.map((token) => ({
      to: token,
      sound: 'default',
      title: options.title,
      body: options.body,
      data: options.data || {},
      badge: 1,
    }));

    // Expo accepts at most 100 messages per request. Report partial success
    // without hiding tickets already accepted when a later batch fails.
    const tickets: unknown[] = [];
    const errors: string[] = [];
    let sent = 0;
    for (let offset = 0; offset < messages.length; offset += 100) {
      try {
        const response = await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Accept-Encoding': 'gzip, deflate',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(messages.slice(offset, offset + 100)),
        });
        if (!response.ok) throw new Error(`Expo HTTP ${response.status}`);
        const result = await response.json() as { data?: unknown[] };
        const batchTickets = Array.isArray(result.data) ? result.data : [];
        tickets.push(...batchTickets);
        sent += batchTickets.filter((ticket) =>
          typeof ticket === 'object' && ticket !== null && 'status' in ticket && ticket.status === 'ok'
        ).length;
      } catch (err: any) {
        errors.push(err instanceof Error ? err.message : String(err));
        this.logger.warn(`Expo push batch failed: ${err.message}`);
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

  // ─── Helpers: Role checks ──────────────────────────────────────────────────
  async assertGroupRole(userId: string, groupId: number, allowedRoles: string[] = ['teacher', 'assistant_teacher']) {
    if (!Number.isSafeInteger(groupId) || groupId < 1) {
      throw new BadRequestException('A valid group ID is required.');
    }
    const db = this.dbService.getDb();

    // Teacher permissions are scoped to an explicit active group assignment.
    // Platform administrators can manage assignments, but do not impersonate
    // teachers or gain access to teacher-only attendance and roster actions.
    const activeGroup = await db.select({ id: schema.groups.id })
      .from(schema.groups)
      .innerJoin(schema.communities, eq(schema.groups.communityId, schema.communities.id))
      .where(and(
        eq(schema.groups.id, groupId),
        eq(schema.groups.status, 'active'),
        eq(schema.communities.status, 'active'),
      ))
      .limit(1);
    if (!activeGroup.length) {
      throw new ForbiddenException('Teacher actions are only available in active groups.');
    }

    const membership = await db
      .select()
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, userId),
          eq(schema.groupMembers.status, 'active'),
          inArray(schema.groupMembers.role, allowedRoles),
        ),
      )
      .limit(1);

    if (!membership[0] || !allowedRoles.includes(membership[0].role)) {
      throw new ForbiddenException(
        `Access denied: requires one of [${allowedRoles.join(', ')}] roles in group ${groupId}`,
      );
    }

    return membership[0];
  }

  private async assertCanManageGroup(userId: string, groupId: number) {
    if (!Number.isSafeInteger(groupId) || groupId < 1) {
      throw new BadRequestException('A valid group ID is required.');
    }
    const db = this.dbService.getDb();
    const groups = await db.select({
      communityId: schema.groups.communityId,
      status: schema.groups.status,
      communityStatus: schema.communities.status,
    })
      .from(schema.groups)
      .innerJoin(schema.communities, eq(schema.groups.communityId, schema.communities.id))
      .where(eq(schema.groups.id, groupId))
      .limit(1);
    if (!groups.length || groups[0].status !== 'active' || groups[0].communityStatus !== 'active') {
      throw new NotFoundException('Active group not found.');
    }
    const platformRole = await this.getUserRole(userId);
    if (platformRole === 'superadmin' || platformRole === 'elevated_admin') return;
    const communityMembership = await db.select({ role: schema.communityMembers.role })
      .from(schema.communityMembers)
      .where(and(
        eq(schema.communityMembers.communityId, groups[0].communityId),
        eq(schema.communityMembers.userId, userId),
        eq(schema.communityMembers.status, 'active'),
      )).limit(1);
    if (['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(communityMembership[0]?.role ?? '')) return;
    await this.assertGroupRole(userId, groupId, ['teacher', 'assistant_teacher']);
  }

  private async assertCanManageGroupStaffing(userId: string, groupId: number) {
    if (!Number.isSafeInteger(groupId) || groupId < 1) {
      throw new BadRequestException('A valid group ID is required.');
    }
    const db = this.dbService.getDb();
    const rows = await db.select({
      communityId: schema.groups.communityId,
      groupStatus: schema.groups.status,
      communityStatus: schema.communities.status,
    })
      .from(schema.groups)
      .innerJoin(schema.communities, eq(schema.groups.communityId, schema.communities.id))
      .where(eq(schema.groups.id, groupId))
      .limit(1);
    if (!rows.length || rows[0].groupStatus !== 'active' || rows[0].communityStatus !== 'active') {
      throw new NotFoundException('Active group not found.');
    }

    const platformRole = await this.getUserRole(userId);
    if (platformRole === 'superadmin' || platformRole === 'elevated_admin') {
      return { communityId: rows[0].communityId };
    }

    const membership = await db.select({ role: schema.communityMembers.role })
      .from(schema.communityMembers)
      .where(and(
        eq(schema.communityMembers.communityId, rows[0].communityId),
        eq(schema.communityMembers.userId, userId),
        eq(schema.communityMembers.status, 'active'),
      ))
      .limit(1);
    if (!['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(membership[0]?.role ?? '')) {
      throw new ForbiddenException('Community Owner or Community Admin access is required to manage Sunday School teachers in this community.');
    }
    return { communityId: rows[0].communityId };
  }

  private generateInviteCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let result = '';
    for (let i = 0; i < 6; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
  }

  // ─── Invite Code Generation ────────────────────────────────────────────────
  async generateInvite(userId: string, groupId: number, regenerate: boolean = false) {
    if (!Number.isSafeInteger(groupId) || groupId < 1 || typeof regenerate !== 'boolean') {
      throw new BadRequestException('Group ID and regenerate flag are invalid.');
    }
    await this.assertGroupRole(userId, groupId, ['teacher', 'assistant_teacher']);
    const db = this.dbService.getDb();

    const groups = await db
      .select({
        id: schema.groups.id,
        communityId: schema.groups.communityId,
        name: schema.groups.name,
        slug: schema.groups.slug,
        description: schema.groups.description,
        groupImage: schema.groups.groupImage,
        category: schema.groups.category,
        status: schema.groups.status,
        onlyAdminsCanPost: schema.groups.onlyAdminsCanPost,
        createdAt: schema.groups.createdAt,
        updatedAt: schema.groups.updatedAt,
      })
      .from(schema.groups)
      .where(eq(schema.groups.id, groupId))
      .limit(1);

    const group = groups[0];
    if (!group) throw new NotFoundException('Group not found');

    if (group.inviteCode && !regenerate) {
      return {
        success: true,
        groupId: group.id,
        groupName: group.name,
        inviteCode: group.inviteCode,
        joinUrl: `/join?code=${group.inviteCode}`,
      };
    }

    let newCode = this.generateInviteCode();
    let collision = true;
    let attempts = 0;

    while (collision && attempts < 10) {
      const existing = await db
        .select()
        .from(schema.groups)
        .where(eq(schema.groups.inviteCode, newCode))
        .limit(1);

      if (existing.length === 0) {
        collision = false;
      } else {
        newCode = this.generateInviteCode();
        attempts++;
      }
    }

    await db
      .update(schema.groups)
      .set({ inviteCode: newCode, updatedAt: new Date() })
      .where(eq(schema.groups.id, groupId));

    return {
      success: true,
      groupId: group.id,
      groupName: group.name,
      inviteCode: newCode,
      joinUrl: `/join?code=${newCode}`,
    };
  }

  // ─── Join Group with 6-Digit Code ──────────────────────────────────────────
  async joinGroup(userId: string, inviteCode: string, whatsappNumber?: string) {
    if (typeof inviteCode !== 'string' || !/^[A-Z0-9]{4,10}$/i.test(inviteCode.trim())) {
      throw new BadRequestException('A valid group invite code is required.');
    }
    if (whatsappNumber !== undefined && (
      typeof whatsappNumber !== 'string' ||
      whatsappNumber.length > 25 ||
      !/^[+0-9()\-\s]*$/.test(whatsappNumber)
    )) {
      throw new BadRequestException('WhatsApp number format is invalid.');
    }
    const db = this.dbService.getDb();
    const cleanCode = inviteCode.trim().toUpperCase();

    // If whatsappNumber is provided, automatically record it on the user's profile
    if (whatsappNumber && whatsappNumber.trim()) {
      await db
        .update(schema.users)
        .set({
          whatsappNumber: whatsappNumber.trim(),
          phone: whatsappNumber.trim(),
          updatedAt: new Date(),
        })
        .where(eq(schema.users.id, userId));
    }

    const groups = await db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.inviteCode, cleanCode))
      .limit(1);

    const group = groups[0];
    if (!group) {
      throw new NotFoundException('Invalid invite code. Class not found.');
    }

    if (group.status !== 'active') {
      throw new BadRequestException('This group is no longer accepting new members.');
    }
    if (group.privacySetting === 'hidden') {
      const role = await this.getUserRole(userId);
      if (!['superadmin', 'elevated_admin'].includes(role)) {
        throw new ForbiddenException('This hidden group is reserved for Super Admins and Elevated Admins.');
      }
    }

    const userRows = await db
      .select({ whatsappNumber: schema.users.whatsappNumber, phone: schema.users.phone })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);

    const resolvedWhatsApp =
      whatsappNumber?.trim() || userRows[0]?.whatsappNumber || userRows[0]?.phone || null;

    const existingMembership = await db
      .select()
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, group.id),
          eq(schema.groupMembers.userId, userId),
        ),
      )
      .limit(1);

    if (existingMembership[0]) {
      if (existingMembership[0].status === 'active') {
        return {
          success: true,
          message: 'You are already a member of this group.',
          groupId: group.id,
          groupName: group.name,
          role: existingMembership[0].role,
          whatsappNumber: resolvedWhatsApp,
        };
      }

      await db
        .update(schema.groupMembers)
        .set({
          status: 'active',
          joinedAt: new Date(),
          metadata: { whatsappNumber: resolvedWhatsApp },
        })
        .where(eq(schema.groupMembers.id, existingMembership[0].id));

      return {
        success: true,
        message: 'Welcome back! Group membership reactivated.',
        groupId: group.id,
        groupName: group.name,
        role: existingMembership[0].role,
        whatsappNumber: resolvedWhatsApp,
      };
    }

    const inserted = await db
      .insert(schema.groupMembers)
      .values({
        groupId: group.id,
        userId,
        role: 'student',
        status: 'active',
        metadata: { whatsappNumber: resolvedWhatsApp },
      })
      .returning();

    return {
      success: true,
      message: `Successfully joined ${group.name}!`,
      groupId: group.id,
      groupName: group.name,
      membershipId: inserted[0]?.id,
      role: 'student',
      whatsappNumber: resolvedWhatsApp,
    };
  }

  // ─── Batch Offline Reading Log Ingestion ───────────────────────────────────
  async syncTracking(userId: string, logs: ReadingLogItemDto[]) {
    if (!Array.isArray(logs) || logs.length > 100) {
      throw new BadRequestException('A maximum of 100 reading logs can be synced per request.');
    }
    const db = this.dbService.getDb();
    const syncedIds: string[] = [];
    const skippedDuplicateIds: string[] = [];
    const pendingRows: Array<typeof schema.readingLogs.$inferInsert> = [];

    for (const log of logs) {
      if (!log || typeof log.clientLogId !== 'string' || log.clientLogId.length > 128 ||
          typeof log.contentId !== 'string' || log.contentId.length > 200) {
        throw new BadRequestException('Reading log identifiers are invalid.');
      }
      const completedAt = new Date(log.completedAt);
      if (Number.isNaN(completedAt.getTime()) || completedAt.getTime() > Date.now() + 5 * 60 * 1000) {
        throw new BadRequestException('Reading log completion time is invalid.');
      }
      if (log.startVerse !== undefined && log.endVerse !== undefined && log.endVerse < log.startVerse) {
        throw new BadRequestException('A reading record has an invalid verse range.');
      }
      if (log.groupId !== undefined && log.groupId !== null) {
        const membership = await db
          .select({ id: schema.groupMembers.id })
          .from(schema.groupMembers)
          .where(and(
            eq(schema.groupMembers.groupId, log.groupId),
            eq(schema.groupMembers.userId, userId),
            eq(schema.groupMembers.status, 'active'),
          ))
          .limit(1);
        if (!membership.length) {
          throw new ForbiddenException('Reading logs can only be assigned to one of your active groups.');
        }
      }

      pendingRows.push({
        userId,
        groupId: log.groupId ?? null,
        contentId: log.contentId,
        contentType: log.contentType ?? 'bible_chapter',
        bookNumber: log.bookNumber ?? null,
        chapter: log.chapter ?? null,
        translation: log.translation ?? null,
        startVerse: log.startVerse ?? null,
        endVerse: log.endVerse ?? null,
        timeSpent: Math.min(Math.max(Number(log.timeSpent) || 0, 0), 86400),
        scrollDepth: Math.min(Math.max(Number(log.scrollDepth) || 0, 0), 100),
        completedAt,
        clientLogId: log.clientLogId,
        syncedAt: new Date(),
      });
    }

    await this.dbService.withReadingLogsDb(userId, async (readingDb: any) => {
      for (const row of pendingRows) {
        const existing = await readingDb
          .select({ id: schema.readingLogs.id })
          .from(schema.readingLogs)
          .where(and(
            eq(schema.readingLogs.userId, userId),
            eq(schema.readingLogs.clientLogId, row.clientLogId!),
          ))
          .limit(1);

        if (existing.length > 0) {
          skippedDuplicateIds.push(row.clientLogId!);
          continue;
        }

        const inserted = await readingDb.insert(schema.readingLogs).values(row)
          .onConflictDoNothing({ target: schema.readingLogs.clientLogId })
          .returning({ id: schema.readingLogs.id });

        if (inserted.length) syncedIds.push(row.clientLogId!);
        else skippedDuplicateIds.push(row.clientLogId!);
      }
    });

    return {
      success: true,
      receivedCount: logs.length,
      syncedCount: syncedIds.length,
      syncedIds,
      duplicateSkippedCount: skippedDuplicateIds.length,
    };
  }

  // ─── Teacher Roster & Streak Calculation ───────────────────────────────────
  async getRoster(userId: string, groupId: number) {
    await this.assertGroupRole(userId, groupId, ['teacher', 'assistant_teacher']);
    const db = this.dbService.getDb();

    const groupRows = await db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.id, groupId))
      .limit(1);

    const group = groupRows[0];
    if (!group) throw new NotFoundException('Group not found');

    const students = await db
      .select({
        id: schema.groupMembers.id,
        userId: schema.groupMembers.userId,
        role: schema.groupMembers.role,
        joinedAt: schema.groupMembers.joinedAt,
        name: schema.users.name,
        email: schema.users.email,
        avatar: schema.users.avatar,
      })
      .from(schema.groupMembers)
      .innerJoin(schema.users, eq(schema.groupMembers.userId, schema.users.id))
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.status, 'active'),
          eq(schema.groupMembers.role, 'student'),
        ),
      )
      .orderBy(asc(schema.users.name));

    if (students.length === 0) {
      return {
        group: { id: group.id, name: group.name, inviteCode: group.inviteCode },
        totalStudents: 0,
        students: [],
      };
    }

    const studentUserIds = students.map((s: any) => s.userId);

    const { readingAggregations, recentReadingDates } = await this.dbService.withReadingLogsDb(
      userId,
      async (readingDb: any) => {
        const readingAggregations = await readingDb
          .select({
            userId: schema.readingLogs.userId,
            totalChaptersRead: sql<number>`count(distinct ${schema.readingLogs.contentId})::int`,
            totalTimeSpentSeconds: sql<number>`coalesce(sum(${schema.readingLogs.timeSpent}), 0)::int`,
            lastCompletedAt: sql<string>`max(${schema.readingLogs.completedAt})`,
          })
          .from(schema.readingLogs)
          .where(and(inArray(schema.readingLogs.userId, studentUserIds), eq(schema.readingLogs.groupId, groupId)))
          .groupBy(schema.readingLogs.userId);

        const recentReadingDates = await readingDb
          .select({
            userId: schema.readingLogs.userId,
            readingDate: sql<string>`to_char(${schema.readingLogs.completedAt}, 'YYYY-MM-DD')`,
          })
          .from(schema.readingLogs)
          .where(
            and(
              inArray(schema.readingLogs.userId, studentUserIds),
              eq(schema.readingLogs.groupId, groupId),
              sql`${schema.readingLogs.completedAt} >= now() - interval '60 days'`,
            ),
          )
          .groupBy(
            schema.readingLogs.userId,
            sql`to_char(${schema.readingLogs.completedAt}, 'YYYY-MM-DD')`,
          )
          .orderBy(desc(sql`to_char(${schema.readingLogs.completedAt}, 'YYYY-MM-DD')`));

        return { readingAggregations, recentReadingDates };
      },
    );

    const aggMap = new Map<string, any>(
      readingAggregations.map((a: any) => [a.userId, a]),
    );


    const userDatesMap = new Map<string, Set<string>>();
    for (const row of recentReadingDates) {
      if (!userDatesMap.has(row.userId)) {
        userDatesMap.set(row.userId, new Set());
      }
      userDatesMap.get(row.userId)!.add(row.readingDate);
    }

    const calculateStreak = (dateSet?: Set<string>): number => {
      if (!dateSet || dateSet.size === 0) return 0;
      const today = new Date();
      let streak = 0;
      let checkDate = new Date(today);
      const formatDate = (d: Date) => d.toISOString().split('T')[0];

      let dateStr = formatDate(checkDate);
      if (!dateSet.has(dateStr)) {
        checkDate.setDate(checkDate.getDate() - 1);
        dateStr = formatDate(checkDate);
        if (!dateSet.has(dateStr)) {
          return 0;
        }
      }

      while (dateSet.has(formatDate(checkDate))) {
        streak++;
        checkDate.setDate(checkDate.getDate() - 1);
      }
      return streak;
    };

    const enrichedStudents = students.map((student: any) => {
      const agg = aggMap.get(student.userId);
      const dates = userDatesMap.get(student.userId);
      const streak = calculateStreak(dates);

      return {
        userId: student.userId,
        name: student.name || 'Anonymous Member',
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

    return {
      group: {
        id: group.id,
        name: group.name,
        category: group.category,
        inviteCode: group.inviteCode,
      },
      totalStudents: enrichedStudents.length,
      activeThisWeek: enrichedStudents.filter(
        (s) => s.lastActiveAt && new Date(s.lastActiveAt) > new Date(Date.now() - 7 * 86400000),
      ).length,
      students: enrichedStudents,
    };
  }

  // ─── Create Announcement & Push Notification ───────────────────────────────
  async createAnnouncement(
    userId: string,
    data: {
      groupId: number;
      title: string;
      body: string;
      priority?: 'normal' | 'high' | 'urgent';
      announcementType?: 'general' | 'assignment' | 'event' | 'reminder';
    },
  ) {
    if (!data.title?.trim() || data.title.length > 255 || !data.body?.trim() || data.body.length > 10000) {
      throw new BadRequestException('Announcement title/body is invalid or too long.');
    }
    await this.assertCanManageGroup(userId, data.groupId);
    const db = this.dbService.getDb();

    const groups = await db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.id, data.groupId))
      .limit(1);

    const group = groups[0];
    if (!group) throw new NotFoundException('Group not found');

    const inserted = await db
      .insert(schema.announcements)
      .values({
        groupId: data.groupId,
        communityId: group.communityId,
        authorId: userId,
        title: data.title,
        body: data.body,
        priority: data.priority ?? 'normal',
        announcementType: data.announcementType ?? 'general',
        pushNotificationSent: true,
        status: 'published',
      })
      .returning();

    const announcement = inserted[0];

    const pushResult = await this.sendPushNotification({
      groupId: data.groupId,
      title: `${group.name}: ${data.title}`,
      body: data.body.substring(0, 160),
      category: 'announcement',
      data: {
        announcementId: announcement.id,
        groupId: data.groupId,
        resourceType: 'announcement',
      },
    });

    return {
      success: true,
      message: 'Announcement published and push notification dispatched.',
      announcement,
      pushDelivery: {
        recipientsReached: pushResult.recipientCount,
        devicesSent: pushResult.sent,
      },
    };
  }

  // ─── Attendance Session ────────────────────────────────────────────────────
  async createAttendanceSession(
    userId: string,
    data: {
      groupId: number;
      title?: string;
      sessionType?: 'sunday_school' | 'bible_study' | 'prayer_meeting' | 'event';
      sessionDate?: string;
    },
  ) {
    if (!data || !Number.isSafeInteger(data.groupId) || data.groupId < 1) {
      throw new BadRequestException('A valid group ID is required.');
    }
    if (data.title !== undefined && (typeof data.title !== 'string' || data.title.length > 255)) {
      throw new BadRequestException('Session title cannot exceed 255 characters.');
    }
    if (data.sessionType !== undefined && !['sunday_school', 'bible_study', 'prayer_meeting', 'event'].includes(data.sessionType)) {
      throw new BadRequestException('Invalid attendance session type.');
    }
    if (data.sessionDate !== undefined && Number.isNaN(new Date(data.sessionDate).getTime())) {
      throw new BadRequestException('Session date is invalid.');
    }
    await this.assertGroupRole(userId, data.groupId, ['teacher', 'assistant_teacher']);
    const db = this.dbService.getDb();

    const inserted = await db
      .insert(schema.attendanceSessions)
      .values({
        groupId: data.groupId,
        title: data.title || 'Sunday School Class',
        sessionType: data.sessionType || 'sunday_school',
        sessionDate: data.sessionDate ? new Date(data.sessionDate) : new Date(),
        recordedBy: userId,
      })
      .returning();

    return { success: true, session: inserted[0] };
  }

  // ─── Attendance Records ────────────────────────────────────────────────────
  async recordAttendance(
    userId: string,
    sessionId: number,
    records: Array<{
      userId?: string;
      guestName?: string;
      guestPhone?: string;
      isGuest?: boolean;
      status: 'present' | 'absent' | 'excused' | 'late';
      notes?: string;
    }>,
  ) {
    if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
      throw new BadRequestException('A valid attendance session ID is required.');
    }
    if (!Array.isArray(records) || records.length < 1 || records.length > 500) {
      throw new BadRequestException('Between 1 and 500 attendance records must be submitted.');
    }
    if (records.some((record) =>
      !record ||
      (record.userId !== undefined && typeof record.userId !== 'string') ||
      (record.guestName !== undefined && (typeof record.guestName !== 'string' || record.guestName.length > 255)) ||
      (record.guestPhone !== undefined && (typeof record.guestPhone !== 'string' || record.guestPhone.length > 25)) ||
      (record.notes !== undefined && (typeof record.notes !== 'string' || record.notes.length > 1000))
    )) {
      throw new BadRequestException('Attendance record fields are invalid.');
    }
    const allowedStatuses = ['present', 'absent', 'excused', 'late'];
    if (records.some((record) => !allowedStatuses.includes(record.status))) {
      throw new BadRequestException('Invalid attendance status.');
    }
    const db = this.dbService.getDb();
    const sessions = await db
      .select()
      .from(schema.attendanceSessions)
      .where(eq(schema.attendanceSessions.id, sessionId))
      .limit(1);

    const session = sessions[0];
    if (!session) throw new NotFoundException('Attendance session not found');

    await this.assertGroupRole(userId, session.groupId, ['teacher', 'assistant_teacher']);
    const targetIds = [...new Set(records.filter((r) => !r.isGuest && r.userId).map((r) => r.userId!))];
    if (targetIds.length > 0) {
      const validStudents = await db
        .select({ userId: schema.groupMembers.userId })
        .from(schema.groupMembers)
        .where(and(
          eq(schema.groupMembers.groupId, session.groupId),
          eq(schema.groupMembers.status, 'active'),
          eq(schema.groupMembers.role, 'student'),
          inArray(schema.groupMembers.userId, targetIds),
        ));
      if (validStudents.length !== targetIds.length) {
        throw new ForbiddenException('Attendance can only be recorded for active students in this group.');
      }
    }

    let recordedCount = 0;
    for (const rec of records) {
      if (rec.isGuest || !rec.userId) {
        await db.insert(schema.attendanceRecords).values({
          sessionId,
          groupId: session.groupId,
          userId: null,
          guestName: rec.guestName || 'Visitor',
          guestPhone: rec.guestPhone || null,
          isGuest: true,
          status: rec.status,
          notes: rec.notes ?? null,
          markedAt: new Date(),
        });
      } else {
        await db
          .insert(schema.attendanceRecords)
          .values({
            sessionId,
            groupId: session.groupId,
            userId: rec.userId,
            guestName: null,
            isGuest: false,
            status: rec.status,
            notes: rec.notes ?? null,
            markedAt: new Date(),
          });
      }
      recordedCount++;
    }

    return { success: true, sessionId, recordsMarked: recordedCount };
  }

  // ─── Weekly Report & CSV Export ────────────────────────────────────────────
  async getWeeklyReport(userId: string, groupId: number) {
    await this.assertGroupRole(userId, groupId, ['teacher', 'assistant_teacher']);
    const db = this.dbService.getDb();

    const groups = await db
      .select({
        id: schema.groups.id,
        communityId: schema.groups.communityId,
        name: schema.groups.name,
        slug: schema.groups.slug,
        description: schema.groups.description,
        groupImage: schema.groups.groupImage,
        category: schema.groups.category,
        status: schema.groups.status,
        onlyAdminsCanPost: schema.groups.onlyAdminsCanPost,
        createdAt: schema.groups.createdAt,
        updatedAt: schema.groups.updatedAt,
      })
      .from(schema.groups)
      .where(eq(schema.groups.id, groupId))
      .limit(1);

    const group = groups[0];
    if (!group) throw new NotFoundException('Group not found');

    const students = await db
      .select({
        userId: schema.groupMembers.userId,
        name: schema.users.name,
        email: schema.users.email,
        joinedAt: schema.groupMembers.joinedAt,
      })
      .from(schema.groupMembers)
      .innerJoin(schema.users, eq(schema.groupMembers.userId, schema.users.id))
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.status, 'active'),
          eq(schema.groupMembers.role, 'student'),
        ),
      );

    const studentIds = students.map((s: any) => s.userId);

    const { currentWeekLogs, previousWeekLogs } = await this.dbService.withReadingLogsDb(
      userId,
      async (readingDb: any) => {
        const currentWeekLogs =
          studentIds.length > 0
            ? await readingDb
                .select({
                  userId: schema.readingLogs.userId,
                  chaptersCount: sql<number>`count(distinct ${schema.readingLogs.contentId})::int`,
                  timeSpent: sql<number>`coalesce(sum(${schema.readingLogs.timeSpent}), 0)::int`,
                })
                .from(schema.readingLogs)
                .where(
                  and(
                    inArray(schema.readingLogs.userId, studentIds),
                    eq(schema.readingLogs.groupId, groupId),
                    sql`${schema.readingLogs.completedAt} >= now() - interval '7 days'`,
                  ),
                )
                .groupBy(schema.readingLogs.userId)
            : [];

        const previousWeekLogs =
          studentIds.length > 0
            ? await readingDb
                .select({
                  chaptersCount: sql<number>`count(distinct ${schema.readingLogs.contentId})::int`,
                })
                .from(schema.readingLogs)
                .where(
                  and(
                    inArray(schema.readingLogs.userId, studentIds),
                    eq(schema.readingLogs.groupId, groupId),
                    sql`${schema.readingLogs.completedAt} >= now() - interval '14 days' AND ${schema.readingLogs.completedAt} < now() - interval '7 days'`,
                  ),
                )
            : [];

        return { currentWeekLogs, previousWeekLogs };
      },
    );

    const currentWeekTotalChapters = currentWeekLogs.reduce(
      (acc: number, row: any) => acc + row.chaptersCount,
      0,
    );
    const prevWeekTotalChapters = previousWeekLogs[0]?.chaptersCount ?? 0;
    const chaptersTrendPercent =
      prevWeekTotalChapters > 0
        ? Math.round(((currentWeekTotalChapters - prevWeekTotalChapters) / prevWeekTotalChapters) * 100)
        : currentWeekTotalChapters > 0
        ? 100
        : 0;

    const logMap = new Map<string, any>(currentWeekLogs.map((l: any) => [l.userId, l]));
    const activeStudentCount = currentWeekLogs.filter((l: any) => l.chaptersCount > 0).length;
    const completionRatePercent =
      students.length > 0 ? Math.round((activeStudentCount / students.length) * 100) : 0;

    const csvRows = [
      ['Student Name', 'Email', 'Chapters Read (7d)', 'Minutes Spent', 'Active Status'],
      ...students.map((s: any) => {
        const stats = logMap.get(s.userId);
        const mins = Math.round((stats?.timeSpent ?? 0) / 60);
        return [
          `"${s.name || 'Member'}"`,
          `"${s.email || ''}"`,
          String(stats?.chaptersCount ?? 0),
          String(mins),
          (stats?.chaptersCount ?? 0) > 0 ? 'Active' : 'Inactive',
        ];
      }),
    ];

    const csvExport = csvRows.map((r) => r.join(',')).join('\n');

    return {
      group: { id: group.id, name: group.name, category: group.category },
      reportPeriod: 'Last 7 Days',
      metrics: {
        totalEnrolledStudents: students.length,
        activeStudentsThisWeek: activeStudentCount,
        readingCompletionRate: completionRatePercent,
        totalChaptersCompleted: currentWeekTotalChapters,
        previousWeekChapters: prevWeekTotalChapters,
        chaptersTrendPercent,
      },
      students: students.map((s: any) => ({
        ...s,
        chaptersReadThisWeek: logMap.get(s.userId)?.chaptersCount ?? 0,
        timeSpentMinutes: Math.round((logMap.get(s.userId)?.timeSpent ?? 0) / 60),
        isActiveThisWeek: (logMap.get(s.userId)?.chaptersCount ?? 0) > 0,
      })),
      csvExport,
    };
  }

  // ─── Teacher Follow-Up ─────────────────────────────────────────────────────
  async teacherFollowup(
    userId: string,
    data: {
      groupId: number;
      studentId: string;
      actionType: 'reminder_sent' | 'note_added';
      message?: string;
    },
  ) {
    if (!['reminder_sent', 'note_added'].includes(data.actionType)) throw new BadRequestException('Invalid follow-up action.');
    if (data.message && data.message.length > 500) throw new BadRequestException('Follow-up message cannot exceed 500 characters.');
    await this.assertGroupRole(userId, data.groupId, ['teacher', 'assistant_teacher']);
    const db = this.dbService.getDb();

    const groups = await db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.id, data.groupId))
      .limit(1);

    const group = groups[0];
    if (!group) throw new NotFoundException('Group not found.');
    const studentMembership = await db
      .select({ id: schema.groupMembers.id })
      .from(schema.groupMembers)
      .where(and(
        eq(schema.groupMembers.groupId, data.groupId),
        eq(schema.groupMembers.userId, data.studentId),
        eq(schema.groupMembers.status, 'active'),
        eq(schema.groupMembers.role, 'student'),
      ))
      .limit(1);
    if (!studentMembership.length) {
      throw new ForbiddenException('Follow-up target must be an active student in this group.');
    }

    if (data.actionType === 'reminder_sent') {
      const reminderText =
        data.message ||
        `Gentle reminder from your ${group?.name ?? 'Sunday School'} teacher: Don't forget this week's Bible reading!`;

      await this.sendPushNotification({
        userIds: [data.studentId],
        groupId: data.groupId,
        title: `${group?.name ?? 'Class'} Reading Reminder`,
        body: reminderText,
        category: 'reminder',
        data: { groupId: data.groupId, resourceType: 'reading_reminder' },
      });
    }

    await db.insert(schema.auditLogs).values({
      communityId: group?.communityId,
      groupId: data.groupId,
      actorId: userId,
      action: data.actionType,
      resourceType: 'member',
      resourceId: data.studentId,
      metadata: { message: data.message ?? null },
      occurredAt: new Date(),
    });

    return { success: true, message: 'Follow-up processed successfully.' };
  }

  // ─── Community List Queries ────────────────────────────────────────────────
  async getMyCommunities(userId: string) {
    const db = this.dbService.getDb();
    return db
      .select({
        id: schema.communities.id,
        name: schema.communities.name,
        slug: schema.communities.slug,
        description: schema.communities.description,
        logo: schema.communities.logo,
        coverImage: schema.communities.coverImage,
        location: schema.communities.location,
        role: schema.communityMembers.role,
        status: schema.communityMembers.status,
        joinedAt: schema.communityMembers.joinedAt,
      })
      .from(schema.communityMembers)
      .innerJoin(
        schema.communities,
        eq(schema.communityMembers.communityId, schema.communities.id),
      )
      .where(
        and(
          eq(schema.communityMembers.userId, userId),
          eq(schema.communityMembers.status, 'active'),
          eq(schema.communities.status, 'active'),
        ),
      );
  }

  async getMyCommunityPermissions(userId: string) {
    const role = await this.getUserRole(userId);
    const communities = await this.getMyCommunities(userId);
    const isPlatformGroupManager = ['superadmin', 'elevated_admin'].includes(role);
    const eligibleCommunities = isPlatformGroupManager
      ? await this.getAdminCommunities(userId)
      : communities.filter((community) => ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(community.role));
    return {
      role,
      isPlatformGroupManager,
      canCreateGroup: isPlatformGroupManager || eligibleCommunities.length > 0,
      communities: eligibleCommunities,
    };
  }

  async getMyGroups(userId: string) {
    try {
      await this.syncRingMembershipForUsers([userId]);
    } catch (error) {
      this.logger.warn(`Could not reconcile THE RING membership for ${userId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    const db = this.dbService.getDb();
    return db
      .select({
        id: schema.groups.id,
        communityId: schema.groups.communityId,
        communityName: schema.communities.name,
        name: schema.groups.name,
        slug: schema.groups.slug,
        description: schema.groups.description,
        groupImage: schema.groups.groupImage,
        category: schema.groups.category,
        inviteCode: sql<string | null>`case when ${schema.groupMembers.role} in ('teacher', 'assistant_teacher') then ${schema.groups.inviteCode} else null end`,
        role: schema.groupMembers.role,
        joinedAt: schema.groupMembers.joinedAt,
      })
      .from(schema.groupMembers)
      .innerJoin(schema.groups, eq(schema.groupMembers.groupId, schema.groups.id))
      .innerJoin(schema.communities, eq(schema.groups.communityId, schema.communities.id))
      .where(
        and(
          eq(schema.groupMembers.userId, userId),
          eq(schema.groupMembers.status, 'active'),
        ),
      );
  }

  async getGroupDetails(userId: string, groupId: number) {
    const db = this.dbService.getDb();

    const membership = await db
      .select()
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.userId, userId),
          eq(schema.groupMembers.status, 'active'),
        ),
      )
      .limit(1);

    const groups = await db
      .select()
      .from(schema.groups)
      .where(eq(schema.groups.id, groupId))
      .limit(1);

    const group = groups[0];
    if (!group || group.status !== 'active') throw new NotFoundException('Active group not found');
    const requesterRole = await this.getUserRole(userId);
    if (group.privacySetting === 'hidden' && !['superadmin', 'elevated_admin'].includes(requesterRole)) {
      throw new ForbiddenException('This hidden group is reserved for Super Admins and Elevated Admins.');
    }
    const communityMembership = await db
      .select({ role: schema.communityMembers.role })
      .from(schema.communityMembers)
      .where(and(
        eq(schema.communityMembers.communityId, group.communityId),
        eq(schema.communityMembers.userId, userId),
        eq(schema.communityMembers.status, 'active'),
      ))
      .limit(1);
    const isCommunityLeader = ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(communityMembership[0]?.role ?? '');
    const isPlatformAdmin = ['elevated_admin', 'superadmin'].includes(requesterRole);
    if (!membership.length && !isCommunityLeader && !isPlatformAdmin) {
      throw new ForbiddenException('You are not an active member or administrator of this group community.');
    }

    const recentAnnouncements = await db
      .select({
        id: schema.announcements.id,
        title: schema.announcements.title,
        body: schema.announcements.body,
        priority: schema.announcements.priority,
        announcementType: schema.announcements.announcementType,
        createdAt: schema.announcements.createdAt,
        authorName: schema.users.name,
        authorAvatar: schema.users.avatar,
      })
      .from(schema.announcements)
      .innerJoin(schema.users, eq(schema.announcements.authorId, schema.users.id))
      .where(eq(schema.announcements.groupId, groupId))
      .orderBy(desc(schema.announcements.createdAt))
      .limit(10);

    const activeAssignments = await db
      .select()
      .from(schema.readingAssignments)
      .where(
        and(
          eq(schema.readingAssignments.groupId, groupId),
          eq(schema.readingAssignments.status, 'published'),
        ),
      )
      .orderBy(desc(schema.readingAssignments.dueDate))
      .limit(10);

    return {
      group,
      myRole: membership[0]?.role ?? null,
      announcements: recentAnnouncements,
      assignments: activeAssignments,
    };
  }

  async getTeacherOverview(userId: string, groupId: number) {
    await this.assertGroupRole(userId, groupId, ['teacher', 'assistant_teacher']);
    const db = this.dbService.getDb();

    const studentCountResult = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.groupId, groupId),
          eq(schema.groupMembers.status, 'active'),
          eq(schema.groupMembers.role, 'student'),
        ),
      );
    const totalStudents = studentCountResult[0]?.count ?? 0;

    const activeWeekResult = await this.dbService.withReadingLogsDb(userId, (readingDb: any) =>
      readingDb
        .select({ count: sql<number>`count(distinct ${schema.readingLogs.userId})::int` })
        .from(schema.readingLogs)
        .where(
          and(
            eq(schema.readingLogs.groupId, groupId),
            sql`${schema.readingLogs.completedAt} >= now() - interval '7 days'`,
          ),
        ),
    );
    const activeThisWeek = activeWeekResult[0]?.count ?? 0;

    const latestAssignments = await db
      .select()
      .from(schema.readingAssignments)
      .where(
        and(
          eq(schema.readingAssignments.groupId, groupId),
          eq(schema.readingAssignments.status, 'published'),
        ),
      )
      .orderBy(desc(schema.readingAssignments.dueDate))
      .limit(1);

    const latestAssignment = latestAssignments[0] ?? null;
    let assignmentCompletionRate = 0;
    let completedCount = 0;

    if (latestAssignment && totalStudents > 0) {
      const completedSubs = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.assignmentSubmissions)
        .where(
          and(
            eq(schema.assignmentSubmissions.assignmentId, latestAssignment.id),
            eq(schema.assignmentSubmissions.status, 'submitted'),
          ),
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
  }

  async registerPushToken(userId: string, token: string, platform: 'expo' | 'fcm' | 'apns' = 'expo') {
    if (typeof token !== 'string' || token.trim().length < 10 || token.length > 512) {
      throw new BadRequestException('Push token must be between 10 and 512 characters.');
    }
    if (!['expo', 'fcm', 'apns'].includes(platform)) {
      throw new BadRequestException('Unsupported push token platform.');
    }
    const db = this.dbService.getDb();
    await db
      .insert(schema.pushTokens)
      .values({
        userId,
        token,
        platform,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: schema.pushTokens.token,
        set: {
          userId,
          platform,
          updatedAt: new Date(),
        },
      });
    return { success: true };
  }

  private async getCurrentSuperAdminUserId(): Promise<string | null> {
    const configuredId = this.configService.get<string>('security.adminUserId') || process.env.ADMIN_USER_ID || '';
    const configuredEmail = this.configService.get<string>('security.adminEmail') || process.env.ADMIN_EMAIL || '';
    let accountDb: any = null;
    try { accountDb = this.dbService.getAccountDb(); } catch { /* use Supabase REST below */ }
    let settings: Array<{ superAdminUserId: string }> | null = null;

    try {
      if (!accountDb) throw new Error('Direct Supabase account database is unavailable.');
      settings = await accountDb
        .select({ superAdminUserId: schema.platformAdminSettings.superAdminUserId })
        .from(schema.platformAdminSettings)
        .where(eq(schema.platformAdminSettings.id, 'primary'))
        .limit(1);
    } catch (databaseError) {
      // Fall back to the same Supabase account authority over HTTPS, not to the
      // old environment identity. Otherwise a stale owner could regain access
      // after a completed database-backed handover during a Postgres outage.
      try {
        const { data, error } = await this.dbService.getAccountRestClient()
          .from('platform_admin_settings')
          .select('super_admin_user_id')
          .eq('id', 'primary')
          .maybeSingle();
        if (error) {
          if (error.code !== '42P01' && error.code !== 'PGRST205') {
            throw new ServiceUnavailableException('The current Super Admin could not be verified.');
          }
        } else if (data?.super_admin_user_id) {
          return data.super_admin_user_id;
        } else {
          settings = [];
        }
      } catch (restError) {
        if (restError instanceof ServiceUnavailableException) throw restError;
        throw new ServiceUnavailableException('The current Super Admin could not be verified.');
      }
    }

    if (settings?.[0]?.superAdminUserId) return settings[0].superAdminUserId;

    // No setting means this installation has not completed its first handover.
    // Verify the bootstrap account against Supabase before accepting it.
    if (!configuredId || !configuredEmail) return null;
    let bootstrapEmail: string | null | undefined;
    try {
      if (!accountDb) throw new Error('Direct Supabase account database is unavailable.');
      const rows = await accountDb.select({ email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, configuredId))
        .limit(1);
      bootstrapEmail = rows[0]?.email;
    } catch {
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .select('email')
        .eq('id', configuredId)
        .maybeSingle();
      if (error) throw new ServiceUnavailableException('The bootstrap Super Admin identity could not be verified.');
      bootstrapEmail = data?.email;
    }
    return isConfiguredSuperAdmin(
      { id: configuredId, email: bootstrapEmail },
      { userId: configuredId, email: configuredEmail },
    ) ? configuredId : null;
  }

  private async getAccountUserProfile(userId: string): Promise<any | undefined> {
    try {
      const accountDb = this.dbService.getAccountDb();
      const rows = await accountDb.select().from(schema.users)
        .where(eq(schema.users.id, userId)).limit(1);
      if (rows[0]) return rows[0];
    } catch (error) {
      this.logger.warn(`Direct Supabase profile read failed for ${userId}; using service-role REST: ${error instanceof Error ? error.message : 'unknown error'}`);
    }

    const { data, error } = await this.dbService.getAccountRestClient()
      .from('users').select('*').eq('id', userId).maybeSingle();
    if (error) {
      this.logger.error(`Supabase REST profile read failed for ${userId}: ${error.message}`);
      throw new ServiceUnavailableException('The account profile could not be loaded.');
    }
    if (!data) return undefined;
    return {
      id: data.id,
      email: data.email ?? null,
      name: data.name ?? null,
      avatar: data.avatar ?? null,
      phone: data.phone ?? null,
      whatsappNumber: data.whatsapp_number ?? null,
      role: data.role ?? 'user',
      createdAt: data.created_at,
      updatedAt: data.updated_at,
      lastSignInAt: data.last_sign_in_at,
    };
  }

  private async runAccountRoleRpc(
    functionName: 'set_platform_user_role' | 'transfer_platform_super_admin',
    args: Record<string, unknown>,
  ): Promise<any> {
    const { data, error } = await this.dbService.getAccountRestClient().rpc(functionName, args);
    if (error) {
      if (error.code === '42501') throw new ForbiddenException(error.message);
      if (error.code === 'P0002') throw new NotFoundException(error.message);
      if (error.code === '22023' || error.code === '23514') throw new BadRequestException(error.message);
      this.logger.error(`Supabase role RPC ${functionName} failed: ${error.message}`);
      throw new ServiceUnavailableException('The platform role change could not be committed.');
    }
    return data;
  }

  private async syncRingMembershipForUsers(userIds: string[]): Promise<void> {
    const ids = [...new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0))];
    if (!ids.length) return;

    const contentDb = this.dbService.getDb();
    const accountRest = this.dbService.getAccountRestClient();
    const ringRows = await contentDb
      .select({ id: schema.groups.id })
      .from(schema.groups)
      .where(eq(schema.groups.slug, 'the-ring'))
      .limit(1);
    const ring = ringRows[0];
    if (!ring) return;

    const [profileResponse, communityAdmins, currentSuperAdminId] = await Promise.all([
      accountRest.from('users')
        .select('id,email,name,avatar,phone,whatsapp_number,role')
        .in('id', ids),
      contentDb.select({ userId: schema.communityMembers.userId })
        .from(schema.communityMembers)
        .where(and(
          inArray(schema.communityMembers.userId, ids),
          inArray(schema.communityMembers.role, ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN']),
          eq(schema.communityMembers.status, 'active'),
        )),
      this.getCurrentSuperAdminUserId(),
    ]);
    if (profileResponse.error) {
      throw new ServiceUnavailableException('Supabase profiles could not be loaded for THE RING membership synchronization.');
    }

    const profiles = (profileResponse.data ?? []).map((profile: any) => ({
      id: profile.id,
      email: profile.email ?? null,
      name: profile.name ?? null,
      avatar: profile.avatar ?? null,
      phone: profile.phone ?? null,
      whatsappNumber: profile.whatsapp_number ?? null,
      role: profile.role ?? 'user',
    }));
    const eligible = new Set<string>(communityAdmins.map((row: any) => row.userId));
    for (const profile of profiles) {
      if (['admin', 'elevated_admin', 'superadmin'].includes(profile.role) || profile.id === currentSuperAdminId) {
        eligible.add(profile.id);
      }
    }

    const existingProfiles = await contentDb.select({ id: schema.users.id })
      .from(schema.users).where(inArray(schema.users.id, ids));
    const existingIds = new Set(existingProfiles.map((row: any) => row.id));
    const missingProfiles = profiles.filter((profile: any) => !existingIds.has(profile.id));
    if (missingProfiles.length) {
      await contentDb.insert(schema.users).values(missingProfiles).onConflictDoNothing({ target: schema.users.id });
    }

    const eligibleIds = [...eligible];
    if (eligibleIds.length) {
      await contentDb.insert(schema.groupMembers).values(eligibleIds.map((userId) => ({
        groupId: ring.id,
        userId,
        role: 'moderator',
        status: 'active',
      }))).onConflictDoUpdate({
        target: [schema.groupMembers.groupId, schema.groupMembers.userId],
        set: { role: 'moderator', status: 'active' },
      });
    }

    const revokedIds = ids.filter((id) => !eligible.has(id));
    if (revokedIds.length) {
      await contentDb.update(schema.groupMembers)
        .set({ status: 'removed' })
        .where(and(
          eq(schema.groupMembers.groupId, ring.id),
          inArray(schema.groupMembers.userId, revokedIds),
        ));
    }

    // Supabase's service-role REST client mirrors RLS/Realtime membership;
    // this remains available even when the direct account PostgreSQL URL is down.
    const { data: accountRing, error: accountRingError } = await accountRest
      .from('groups').select('id').eq('slug', 'the-ring').maybeSingle();
    if (accountRingError) {
      throw new ServiceUnavailableException('THE RING account-side group could not be loaded.');
    }
    if (!accountRing) return;

    if (eligibleIds.length) {
      const { error } = await accountRest.from('group_members').upsert(
        eligibleIds.map((userId) => ({
          group_id: accountRing.id,
          user_id: userId,
          role: 'moderator',
          status: 'active',
        })),
        { onConflict: 'group_id,user_id' },
      );
      if (error) throw new ServiceUnavailableException('THE RING membership could not be mirrored to Supabase.');
    }
    if (revokedIds.length) {
      const { error } = await accountRest.from('group_members')
        .update({ status: 'removed' })
        .eq('group_id', accountRing.id)
        .in('user_id', revokedIds);
      if (error) throw new ServiceUnavailableException('Removed THE RING memberships could not be mirrored to Supabase.');
    }
  }

  // ─── User Roles & Admin Hierarchy ──────────────────────────────────────────
  async getUserRole(userId: string): Promise<string> {
    let user: { role?: string | null; email?: string | null } | undefined;
    try {
      const db = this.dbService.getAccountDb();
      const rows = await db
        .select({ role: schema.users.role, email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      user = rows[0];
    } catch (databaseError) {
      this.logger.warn(
        `Direct Supabase account lookup failed; retrying role read through Supabase REST: ${databaseError instanceof Error ? databaseError.message : 'unknown database error'}`,
      );
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .select('role,email')
        .eq('id', userId)
        .maybeSingle();
      if (error) {
        this.logger.error(`Supabase REST role lookup failed: ${error.message}`);
        throw new ServiceUnavailableException('The account role could not be verified.');
      }
      user = data ?? undefined;
    }

    let databaseSuperAdminId: string | null = null;
    try {
      databaseSuperAdminId = await this.getCurrentSuperAdminUserId();
    } catch (error) {
      this.logger.error(`Super Admin setting lookup failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      // If neither PostgreSQL nor Supabase REST can confirm the authority
      // record, fail closed rather than restoring a stale deployment identity.
      throw new ServiceUnavailableException('The platform administrator identity could not be verified.');
    }

    if (databaseSuperAdminId && userId === databaseSuperAdminId) return 'superadmin';

    // Before the first handover, the configured environment identity is the
    // bootstrap authority. Once a DB setting exists, it supersedes that value.
    if (!databaseSuperAdminId && isConfiguredSuperAdmin(
      { id: userId, email: user?.email },
      {
        userId: this.configService.get<string>('security.adminUserId') || process.env.ADMIN_USER_ID,
        email: this.configService.get<string>('security.adminEmail') || process.env.ADMIN_EMAIL,
      },
    )) return 'superadmin';

    const storedRole = user?.role || 'user';
    return storedRole === 'superadmin' ? 'user' : storedRole;
  }

  async assertPlatformRole(userId: string, allowedRoles: string[] = ['admin', 'superadmin']) {
    const role = await this.getUserRole(userId);
    if (!allowedRoles.includes(role)) {
      throw new ForbiddenException('This operation requires platform administrator privileges.');
    }
    return role;
  }

  async elevateUser(
    requesterId: string,
    targetUserId: string,
    targetRole: 'admin' | 'elevated_admin' | 'user',
  ) {
    if (!['user', 'admin', 'elevated_admin'].includes(targetRole)) {
      throw new BadRequestException('Only user, admin, and elevated_admin profile roles can be assigned here.');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
      throw new BadRequestException('Target user ID must be a valid UUID.');
    }
    if (await this.getUserRole(requesterId) !== 'superadmin') {
      throw new ForbiddenException('Only the current Super Admin can appoint or remove platform administrators.');
    }
    if (requesterId === targetUserId) {
      throw new ForbiddenException('You cannot change your own platform role.');
    }

    const target = await this.getAccountUserProfile(targetUserId);
    if (!target) throw new NotFoundException('Target user not found.');
    if (await this.getUserRole(targetUserId) === 'superadmin') {
      throw new ForbiddenException('The active Super Admin cannot be changed through this operation. Use Super Admin transfer instead.');
    }

    const now = new Date();
    let updated: any = null;
    let accountDb: any = null;
    try { accountDb = this.dbService.getAccountDb(); } catch { /* Supabase REST RPC is the fallback. */ }

    if (accountDb) {
      try {
        const rows = await accountDb.transaction(async (tx: any) => {
          const changed = await tx.update(schema.users)
            .set({ role: targetRole, updatedAt: now })
            .where(eq(schema.users.id, targetUserId))
            .returning();
          if (!changed.length) throw new NotFoundException('Target user not found.');
          await tx.insert(schema.auditLogs).values({
            actorId: requesterId,
            action: 'elevate_user_role',
            resourceType: 'user',
            resourceId: targetUserId,
            metadata: { targetRole, requesterRole: 'superadmin' },
            occurredAt: now,
          });
          return changed[0];
        });
        updated = rows;
      } catch (error) {
        this.logger.warn(`Direct Supabase role update failed; retrying through the transactional service-role RPC: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
    }

    if (!updated) {
      const result = await this.runAccountRoleRpc('set_platform_user_role', {
        p_requester_id: requesterId,
        p_target_user_id: targetUserId,
        p_target_role: targetRole,
      });
      updated = {
        ...target,
        id: result?.id ?? targetUserId,
        role: result?.role ?? targetRole,
        updatedAt: result?.updatedAt ?? now,
      };
    }

    const neonDb = this.dbService.getNeonDb();
    if (neonDb) {
      try {
        await neonDb.insert(schema.users).values({
          id: target.id,
          email: target.email,
          name: target.name,
          avatar: target.avatar,
          phone: target.phone,
          whatsappNumber: target.whatsappNumber,
          role: targetRole,
        }).onConflictDoUpdate({
          target: schema.users.id,
          set: { role: targetRole, updatedAt: now },
        });
      } catch (error) {
        this.logger.error(`Role mirror failed for user ${targetUserId}; Supabase remains authoritative: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
    }

    try {
      await this.syncRingMembershipForUsers([targetUserId]);
    } catch (error) {
      this.logger.warn(`THE RING membership reconciliation failed for ${targetUserId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }

    return {
      success: true,
      message: `User ${targetUserId} has been updated to role ${targetRole}.`,
      user: updated,
    };
  }

  async transferSuperAdmin(requesterId: string, targetUserId: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
      throw new BadRequestException('The next Super Admin must be a valid registered user.');
    }
    if (await this.getUserRole(requesterId) !== 'superadmin') {
      throw new ForbiddenException('Only the current Super Admin can transfer platform ownership.');
    }
    if (requesterId === targetUserId) {
      throw new BadRequestException('Choose a different Elevated Admin for the handover.');
    }

    const [target, previous] = await Promise.all([
      this.getAccountUserProfile(targetUserId),
      this.getAccountUserProfile(requesterId),
    ]);
    if (!target) throw new NotFoundException('The selected user does not exist.');
    if (target.role !== 'elevated_admin') {
      throw new BadRequestException('Only an existing Elevated Admin can become Super Admin. Appoint the person as Elevated Admin first.');
    }
    if (!previous) throw new NotFoundException('The current Super Admin profile could not be found.');

    const now = new Date();
    let transferred = false;
    let accountDb: any = null;
    try { accountDb = this.dbService.getAccountDb(); } catch { /* Supabase REST RPC is the fallback. */ }

    if (accountDb) {
      try {
        await accountDb.transaction(async (tx: any) => {
          await tx.update(schema.users)
            .set({ role: 'elevated_admin', updatedAt: now })
            .where(eq(schema.users.id, requesterId));
          await tx.update(schema.users)
            .set({ role: 'superadmin', updatedAt: now })
            .where(eq(schema.users.id, targetUserId));
          await tx.insert(schema.platformAdminSettings).values({
            id: 'primary',
            superAdminUserId: targetUserId,
            updatedBy: requesterId,
            updatedAt: now,
          }).onConflictDoUpdate({
            target: schema.platformAdminSettings.id,
            set: { superAdminUserId: targetUserId, updatedBy: requesterId, updatedAt: now },
          });
          await tx.insert(schema.auditLogs).values({
            actorId: requesterId,
            action: 'transfer_super_admin',
            resourceType: 'user',
            resourceId: targetUserId,
            metadata: { previousSuperAdminId: requesterId, nextSuperAdminId: targetUserId },
            occurredAt: now,
          });
        });
        transferred = true;
      } catch (error) {
        this.logger.warn(`Direct Supabase Super Admin transfer failed; retrying through the transactional service-role RPC: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
    }

    if (!transferred) {
      await this.runAccountRoleRpc('transfer_platform_super_admin', {
        p_requester_id: requesterId,
        p_target_user_id: targetUserId,
      });
    }

    const neonDb = this.dbService.getNeonDb();
    if (neonDb) {
      try {
        await neonDb.insert(schema.users).values([
          {
            id: previous.id, email: previous.email, name: previous.name, avatar: previous.avatar,
            phone: previous.phone, whatsappNumber: previous.whatsappNumber, role: 'elevated_admin',
          },
          {
            id: target.id, email: target.email, name: target.name, avatar: target.avatar,
            phone: target.phone, whatsappNumber: target.whatsappNumber, role: 'superadmin',
          },
        ]).onConflictDoUpdate({
          target: schema.users.id,
          set: { updatedAt: now },
        });
        await neonDb.update(schema.users).set({ role: 'elevated_admin', updatedAt: now }).where(eq(schema.users.id, requesterId));
        await neonDb.update(schema.users).set({ role: 'superadmin', updatedAt: now }).where(eq(schema.users.id, targetUserId));
      } catch (error) {
        this.logger.error(`Super Admin role mirror failed after the authoritative Supabase transfer: ${error instanceof Error ? error.message : 'unknown error'}`);
      }
    }

    try {
      await this.syncRingMembershipForUsers([requesterId, targetUserId]);
    } catch (error) {
      this.logger.warn(`THE RING membership reconciliation after Super Admin transfer failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }

    return {
      success: true,
      previousSuperAdminId: requesterId,
      superAdminId: targetUserId,
      message: 'Super Admin authority has been transferred. The previous Super Admin remains an Elevated Admin.',
    };
  }

  async getAllUsersAndAdmins(requesterId: string) {
    const requesterRole = await this.getUserRole(requesterId);
    if (requesterRole !== 'superadmin' && requesterRole !== 'elevated_admin') {
      throw new ForbiddenException('Only Super Admin and Elevated Admin can view the complete user directory.');
    }

    let directory: any[];
    try {
      const accountDb = this.dbService.getAccountDb();
      directory = await accountDb
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          avatar: schema.users.avatar,
          phone: schema.users.phone,
          whatsappNumber: schema.users.whatsappNumber,
          role: schema.users.role,
          createdAt: schema.users.createdAt,
          updatedAt: schema.users.updatedAt,
          lastSignInAt: schema.users.lastSignInAt,
        })
        .from(schema.users)
        .orderBy(asc(schema.users.name));
    } catch (databaseError) {
      this.logger.warn(
        `Direct Supabase directory query failed; retrying through Supabase REST: ${databaseError instanceof Error ? databaseError.message : 'unknown database error'}`,
      );
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .select('id,name,email,avatar,phone,whatsapp_number,role,created_at,updated_at,last_sign_in_at')
        .order('name', { ascending: true });
      if (error) {
        this.logger.error(`Supabase REST directory query failed: ${error.message}`);
        throw new ServiceUnavailableException('The account directory is temporarily unavailable.');
      }
      directory = (data ?? []).map((user: any) => ({
        id: user.id,
        name: user.name ?? null,
        email: user.email ?? null,
        avatar: user.avatar ?? null,
        phone: user.phone ?? null,
        whatsappNumber: user.whatsapp_number ?? null,
        role: user.role ?? 'user',
        createdAt: user.created_at,
        updatedAt: user.updated_at,
        lastSignInAt: user.last_sign_in_at,
      }));
    }

    const activeSuperAdminId = await this.getCurrentSuperAdminUserId();
    const accountRoles = directory.map((person) => ({
      ...person,
      role: person.id === activeSuperAdminId ? 'superadmin' : person.role === 'superadmin' ? 'user' : person.role,
      communities: [] as Array<{ id: string; name: string; role: string; joinedAt: Date | string }>,
      groups: [] as Array<{ id: number; name: string; category: string; role: string; joinedAt: Date | string }>,
    }));

    try {
      const contentDb = this.dbService.getDb();
      const userIds = accountRoles.map((person) => person.id);
      if (userIds.length) {
        const [communityRows, groupRows] = await Promise.all([
          contentDb.select({
            userId: schema.communityMembers.userId,
            communityId: schema.communities.id,
            communityName: schema.communities.name,
            role: schema.communityMembers.role,
            joinedAt: schema.communityMembers.joinedAt,
          })
            .from(schema.communityMembers)
            .innerJoin(schema.communities, eq(schema.communityMembers.communityId, schema.communities.id))
            .where(and(
              inArray(schema.communityMembers.userId, userIds),
              eq(schema.communityMembers.status, 'active'),
            )),
          contentDb.select({
            userId: schema.groupMembers.userId,
            groupId: schema.groups.id,
            groupName: schema.groups.name,
            category: schema.groups.category,
            role: schema.groupMembers.role,
            joinedAt: schema.groupMembers.joinedAt,
          })
            .from(schema.groupMembers)
            .innerJoin(schema.groups, eq(schema.groupMembers.groupId, schema.groups.id))
            .where(and(
              inArray(schema.groupMembers.userId, userIds),
              eq(schema.groupMembers.status, 'active'),
            )),
        ]);
        const byId = new Map(accountRoles.map((person) => [person.id, person]));
        for (const row of communityRows) {
          byId.get(row.userId)?.communities.push({
            id: row.communityId,
            name: row.communityName,
            role: row.role,
            joinedAt: row.joinedAt,
          });
        }
        for (const row of groupRows) {
          byId.get(row.userId)?.groups.push({
            id: row.groupId,
            name: row.groupName,
            category: row.category,
            role: row.role,
            joinedAt: row.joinedAt,
          });
        }
        for (const person of accountRoles) {
          person.communityCount = person.communities.length;
          person.groupCount = person.groups.length;
        }

        try {
          await this.syncRingMembershipForUsers(accountRoles.map((person) => person.id));
        } catch (error) {
          this.logger.warn(`Administrator THE RING reconciliation did not complete: ${error instanceof Error ? error.message : 'unknown error'}`);
        }
      }
    } catch (error) {
      this.logger.warn(`Extended directory memberships are temporarily unavailable: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    return accountRoles;
  }

  // ─── Custom Fellowships / Communities ──────────────────────────────────────
  async createCustomCommunity(
    userId: string,
    data: {
      name: string;
      description?: string;
      location?: string;
      category?: string;
    },
  ) {
    if (!data || typeof data.name !== 'string' || data.name.trim().length < 3 || data.name.trim().length > 120) {
      throw new BadRequestException('Community name must be between 3 and 120 characters.');
    }
    if (data.description !== undefined && (typeof data.description !== 'string' || data.description.length > 2000)) {
      throw new BadRequestException('Community description cannot exceed 2,000 characters.');
    }
    if (data.location !== undefined && (typeof data.location !== 'string' || data.location.length > 255)) {
      throw new BadRequestException('Community location cannot exceed 255 characters.');
    }
    if (data.category !== undefined && (typeof data.category !== 'string' || data.category.length > 100)) {
      throw new BadRequestException('Community category cannot exceed 100 characters.');
    }
    const db = this.dbService.getDb();
    const userRole = await this.getUserRole(userId);
    const slug =
      data.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') +
      '-' +
      Math.random().toString(36).substring(2, 6);

    const isAutoApproved = userRole === 'superadmin' || userRole === 'elevated_admin';
    const status = isAutoApproved ? 'active' : 'pending_approval';

    const inserted = await db
      .insert(schema.communities)
      .values({
        name: data.name,
        slug,
        description: data.description,
        location: data.location,
        status,
        createdBy: userId,
        approvedBy: isAutoApproved ? userId : null,
      })
      .returning();

    const community = inserted[0];

    // A pending fellowship must not grant active owner permissions before
    // elevated-admin approval. The creator becomes owner when the approval
    // decision is recorded (or immediately for an elevated administrator).
    await db.insert(schema.communityMembers).values({
      communityId: community.id,
      userId,
      role: isAutoApproved ? 'COMMUNITY_OWNER' : 'MEMBER',
      status: isAutoApproved ? 'active' : 'pending',
      approvedBy: isAutoApproved ? userId : null,
    });

    return {
      success: true,
      status,
      message: isAutoApproved
        ? 'Community created and active!'
        : 'Community created and submitted for elevated admin approval.',
      community,
    };
  }

  async createGroup(
    requesterId: string,
    data: {
      communityId?: string;
      name: string;
      description?: string;
      category?: string;
      privacySetting?: 'public' | 'private' | 'hidden';
      onlyAdminsCanPost?: boolean;
    },
  ) {
    if (!data || typeof data.name !== 'string' || data.name.trim().length < 3 || data.name.trim().length > 100) {
      throw new BadRequestException('Group name must be between 3 and 100 characters.');
    }
    if (data.description !== undefined && (typeof data.description !== 'string' || data.description.length > 2000)) {
      throw new BadRequestException('Group description cannot exceed 2,000 characters.');
    }
    if (data.category !== undefined && (typeof data.category !== 'string' || data.category.trim().length > 100)) {
      throw new BadRequestException('Group category cannot exceed 100 characters.');
    }
    if (data.privacySetting !== undefined && !['public', 'private', 'hidden'].includes(data.privacySetting)) {
      throw new BadRequestException('Choose a valid group privacy setting.');
    }
    if (data.onlyAdminsCanPost !== undefined && typeof data.onlyAdminsCanPost !== 'boolean') {
      throw new BadRequestException('The posting permission must be true or false.');
    }

    const requesterRole = await this.getUserRole(requesterId);
    const isPlatformOwner = ['superadmin', 'elevated_admin'].includes(requesterRole);
    const isPlatformAdmin = requesterRole === 'admin';

    if (!isPlatformOwner && !isPlatformAdmin && requesterRole !== 'user') {
      throw new ForbiddenException('Your current role cannot create groups.');
    }

    const db = this.dbService.getDb();
    let communityId = data.communityId;
    if (communityId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(communityId)) {
      throw new BadRequestException('Choose a valid community.');
    }

    if (!communityId && isPlatformOwner) {
      const platformCommunity = await db.select({ id: schema.communities.id })
        .from(schema.communities)
        .where(and(
          eq(schema.communities.slug, 'daily-love-for-jesus-platform'),
          eq(schema.communities.status, 'active'),
        ))
        .limit(1);
      communityId = platformCommunity[0]?.id;
    }

    if (!communityId) {
      const memberships = await db.select({ communityId: schema.communityMembers.communityId })
        .from(schema.communityMembers)
        .where(and(
          eq(schema.communityMembers.userId, requesterId),
          eq(schema.communityMembers.status, 'active'),
          inArray(schema.communityMembers.role, ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN']),
        ));
      const available: string[] = Array.from(new Set<string>(memberships.map((item: any) => String(item.communityId))));
      if (available.length === 1) communityId = available[0];
      else if (available.length > 1) throw new BadRequestException('Select the community where this group should be created.');
    }
    if (!communityId) {
      throw new ForbiddenException('You must be an active Community Owner or Community Admin to create groups in a community.');
    }

    const communityRows = await db.select({ id: schema.communities.id, status: schema.communities.status })
      .from(schema.communities)
      .where(eq(schema.communities.id, communityId))
      .limit(1);
    if (!communityRows.length || communityRows[0].status !== 'active') {
      throw new NotFoundException('The selected community is not active.');
    }

    if (!isPlatformOwner) {
      const communityMembership = await db.select({ role: schema.communityMembers.role })
        .from(schema.communityMembers)
        .where(and(
          eq(schema.communityMembers.communityId, communityId),
          eq(schema.communityMembers.userId, requesterId),
          eq(schema.communityMembers.status, 'active'),
        ))
        .limit(1);
      if (!['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(communityMembership[0]?.role ?? '')) {
        throw new ForbiddenException('You can create groups only inside a community where you are an active Community Owner or Community Admin.');
      }
      if (data.privacySetting === 'hidden') {
        throw new ForbiddenException('Hidden groups can only be created by Super Admins or Elevated Admins.');
      }
    }

    // Profile records are mirrored from Supabase into Neon. Ensure the creator
    // exists before writing the group membership foreign key.
    const mirrored = await db.select({ id: schema.users.id })
      .from(schema.users).where(eq(schema.users.id, requesterId)).limit(1);
    if (!mirrored.length) {
      const profile = await this.getAccountUserProfile(requesterId);
      if (!profile) throw new ServiceUnavailableException('Your account profile could not be synchronized to the community database.');
      await db.insert(schema.users).values({
        id: profile.id,
        email: profile.email,
        name: profile.name,
        avatar: profile.avatar,
        phone: profile.phone,
        whatsappNumber: profile.whatsappNumber,
        role: profile.role,
      }).onConflictDoNothing({ target: schema.users.id });
    }

    const name = data.name.trim();
    const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'group';
    const slug = `${baseSlug}-${crypto.randomUUID().slice(0, 8)}`;
    const privacySetting = data.privacySetting ?? 'public';

    let inviteCode = this.generateInviteCode();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const collision = await db.select({ id: schema.groups.id })
        .from(schema.groups).where(eq(schema.groups.inviteCode, inviteCode)).limit(1);
      if (!collision.length) break;
      inviteCode = this.generateInviteCode();
      if (attempt === 9) throw new ServiceUnavailableException('A unique group invitation code could not be generated. Try again.');
    }

    const now = new Date();
    const result = await db.transaction(async (tx) => {
      const inserted = await tx.insert(schema.groups).values({
        communityId,
        name,
        slug,
        description: data.description?.trim() || null,
        category: data.category?.trim() || 'General Fellowship',
        joinMethod: 'code',
        inviteCode,
        privacySetting,
        onlyAdminsCanPost: data.onlyAdminsCanPost ?? false,
        status: 'active',
        createdBy: requesterId,
        createdAt: now,
        updatedAt: now,
      }).returning();
      const group = inserted[0];
      await tx.insert(schema.groupMembers).values({
        groupId: group.id,
        userId: requesterId,
        role: 'teacher',
        status: 'active',
      }).onConflictDoUpdate({
        target: [schema.groupMembers.groupId, schema.groupMembers.userId],
        set: { role: 'teacher', status: 'active' },
      });
      await tx.insert(schema.auditLogs).values({
        communityId,
        groupId: group.id,
        actorId: requesterId,
        action: 'create_group',
        resourceType: 'group',
        resourceId: String(group.id),
        metadata: { name, privacySetting, joinMethod: 'code' },
        occurredAt: now,
      });
      return group;
    });

    // Mirror community, group and creator membership through Supabase's
    // service-role REST API. This works even when direct PostgreSQL is offline.
    let realtimeMirror = 'synced';
    try {
      const accountRest = this.dbService.getAccountRestClient();
      const communityRows = await db.select().from(schema.communities)
        .where(eq(schema.communities.id, communityId))
        .limit(1);
      const community = communityRows[0];
      if (!community) throw new Error('Community mirror source was not found.');

      const { error: communityMirrorError } = await accountRest.from('communities').upsert({
        id: community.id,
        name: community.name,
        slug: community.slug,
        description: community.description,
        logo: community.logo,
        cover_image: community.coverImage,
        contact_email: community.contactEmail,
        contact_phone: community.contactPhone,
        location: community.location,
        timezone: community.timezone,
        branding_settings: community.brandingSettings,
        join_settings: community.joinSettings,
        status: community.status,
        created_by: community.createdBy,
        approved_by: community.approvedBy,
        created_at: community.createdAt,
        updated_at: community.updatedAt,
      }, { onConflict: 'id' });
      if (communityMirrorError) throw communityMirrorError;

      const { error: groupMirrorError } = await accountRest.from('groups').upsert({
        id: result.id,
        community_id: result.communityId,
        name: result.name,
        slug: result.slug,
        description: result.description,
        group_image: result.groupImage,
        category: result.category,
        join_method: result.joinMethod,
        invite_code: result.inviteCode,
        qr_code_token: result.qrCodeToken,
        privacy_setting: result.privacySetting,
        only_admins_can_post: result.onlyAdminsCanPost,
        status: result.status,
        created_by: result.createdBy,
        created_at: result.createdAt,
        updated_at: result.updatedAt,
      }, { onConflict: 'id' });
      if (groupMirrorError) throw groupMirrorError;

      const { error: membershipMirrorError } = await accountRest.from('group_members').upsert({
        group_id: result.id,
        user_id: requesterId,
        role: 'teacher',
        status: 'active',
      }, { onConflict: 'group_id,user_id' });
      if (membershipMirrorError) throw membershipMirrorError;
    } catch (error) {
      realtimeMirror = 'pending';
      this.logger.error(`Group ${result.id} was created in Neon but its Supabase Realtime mirror failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }

    return {
      success: true,
      message: `Group ${result.name} created.`,
      group: result,
      inviteCode,
      realtimeMirror,
    };
  }

  async getPendingCommunities(requesterId: string) {
    const requesterRole = await this.getUserRole(requesterId);
    if (requesterRole !== 'superadmin' && requesterRole !== 'elevated_admin') {
      throw new ForbiddenException('Only superadmin and elevated_admin can review pending communities.');
    }

    const db = this.dbService.getDb();
    return db
      .select({
        community: schema.communities,
        creator: {
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
        },
      })
      .from(schema.communities)
      .leftJoin(schema.users, eq(schema.communities.createdBy, schema.users.id))
      .where(eq(schema.communities.status, 'pending_approval'))
      .orderBy(desc(schema.communities.createdAt));
  }

  async approveCommunity(
    requesterId: string,
    communityId: string,
    approve: boolean,
    ownerUserId?: string,
  ) {
    if (typeof communityId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(communityId)) {
      throw new BadRequestException('Community ID must be a valid UUID.');
    }
    if (typeof approve !== 'boolean') {
      throw new BadRequestException('Approval decision must be a boolean.');
    }
    if (ownerUserId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerUserId)) {
      throw new BadRequestException('Community owner ID must be a valid UUID.');
    }
    const requesterRole = await this.getUserRole(requesterId);
    if (requesterRole !== 'superadmin' && requesterRole !== 'elevated_admin') {
      throw new ForbiddenException('Only superadmin and elevated_admin can approve communities.');
    }

    const db = this.dbService.getDb();
    const communityRows = await db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.id, communityId))
      .limit(1);
    const community = communityRows[0];
    if (!community) throw new NotFoundException('Community not found.');
    if (community.status !== 'pending_approval') {
      throw new BadRequestException('Only communities awaiting approval can be approved or rejected.');
    }

    if (!approve) {
      const rejected = await db.transaction(async (tx) => {
        const rows = await tx.update(schema.communities)
          .set({ status: 'archived', approvedBy: requesterId, updatedAt: new Date() })
          .where(eq(schema.communities.id, communityId))
          .returning();
        await tx.update(schema.communityMembers)
          .set({ status: 'removed', approvedBy: requesterId })
          .where(eq(schema.communityMembers.communityId, communityId));
        await tx.insert(schema.auditLogs).values({
          actorId: requesterId,
          communityId,
          action: 'reject_community',
          resourceType: 'community',
          resourceId: communityId,
          metadata: { previousStatus: community.status },
          occurredAt: new Date(),
        });
        return rows[0];
      });
      return { success: true, message: 'Community rejected.', community: rejected };
    }

    const selectedOwnerId = ownerUserId ?? community.createdBy ?? undefined;
    if (!selectedOwnerId) {
      throw new BadRequestException('Select a registered user to own this community before approving it.');
    }
    const ownerProfile = await this.getAccountUserProfile(selectedOwnerId);
    if (!ownerProfile) throw new NotFoundException('Selected community owner is not a registered user.');
    const mirroredOwner = await db.select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, selectedOwnerId))
      .limit(1);
    if (!mirroredOwner.length) {
      throw new BadRequestException('The selected owner profile has not synchronized to the app database yet. Run the account sync and retry.');
    }

    const activated = await db.transaction(async (tx) => {
      const rows = await tx.update(schema.communities)
        .set({ status: 'active', approvedBy: requesterId, updatedAt: new Date() })
        .where(eq(schema.communities.id, communityId))
        .returning();
      // Keep exactly one active Community Owner for each community.
      await tx.update(schema.communityMembers)
        .set({ role: 'MEMBER' })
        .where(and(
          eq(schema.communityMembers.communityId, communityId),
          eq(schema.communityMembers.role, 'COMMUNITY_OWNER'),
          notInArray(schema.communityMembers.userId, [selectedOwnerId]),
        ));
      // The creator becomes a normal active member if the elevated admin
      // appoints someone else as owner.
      if (community.createdBy) {
        await tx.update(schema.communityMembers)
          .set({ role: 'MEMBER', status: 'active', approvedBy: requesterId })
          .where(and(
            eq(schema.communityMembers.communityId, communityId),
            eq(schema.communityMembers.userId, community.createdBy),
          ));
      }
      const existingOwnerMembership = await tx.select({ id: schema.communityMembers.id })
        .from(schema.communityMembers)
        .where(and(
          eq(schema.communityMembers.communityId, communityId),
          eq(schema.communityMembers.userId, selectedOwnerId),
        ))
        .limit(1);
      if (existingOwnerMembership.length) {
        await tx.update(schema.communityMembers)
          .set({ role: 'COMMUNITY_OWNER', status: 'active', approvedBy: requesterId })
          .where(and(
            eq(schema.communityMembers.communityId, communityId),
            eq(schema.communityMembers.userId, selectedOwnerId),
          ));
      } else {
        await tx.insert(schema.communityMembers).values({
          communityId,
          userId: selectedOwnerId,
          role: 'COMMUNITY_OWNER',
          status: 'active',
          approvedBy: requesterId,
          invitedBy: requesterId,
        });
      }
      await tx.insert(schema.auditLogs).values({
        actorId: requesterId,
        communityId,
        action: 'approve_community_assign_owner',
        resourceType: 'community',
        resourceId: communityId,
        metadata: { ownerUserId: selectedOwnerId, previousStatus: community.status },
        occurredAt: new Date(),
      });
      return rows[0];
    });

    try {
      await this.syncRingMembershipForUsers([selectedOwnerId]);
    } catch (error) {
      this.logger.warn(`THE RING membership was not synchronized for approved owner ${selectedOwnerId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    return {
      success: true,
      message: 'Community approved and owner assigned.',
      community: activated,
      ownerUserId: selectedOwnerId,
    };
  }

  async getAdminCommunities(requesterId: string) {
    await this.assertPlatformRole(requesterId, ['elevated_admin', 'superadmin']);
    const db = this.dbService.getDb();
    return db.select({
      id: schema.communities.id,
      name: schema.communities.name,
      slug: schema.communities.slug,
      status: schema.communities.status,
      ownerUserId: schema.communityMembers.userId,
      ownerName: schema.users.name,
      ownerEmail: schema.users.email,
    })
      .from(schema.communities)
      .leftJoin(schema.communityMembers, and(
        eq(schema.communityMembers.communityId, schema.communities.id),
        eq(schema.communityMembers.role, 'COMMUNITY_OWNER'),
        eq(schema.communityMembers.status, 'active'),
      ))
      .leftJoin(schema.users, eq(schema.communityMembers.userId, schema.users.id))
      .where(eq(schema.communities.status, 'active'))
      .orderBy(asc(schema.communities.name));
  }

  async getCommunityRoleCandidates(requesterId: string, communityId: string) {
    await this.assertPlatformRole(requesterId, ['elevated_admin', 'superadmin']);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(communityId)) {
      throw new BadRequestException('Community ID must be a valid UUID.');
    }
    const db = this.dbService.getDb();
    const community = await db.select({ id: schema.communities.id })
      .from(schema.communities)
      .where(and(eq(schema.communities.id, communityId), eq(schema.communities.status, 'active')))
      .limit(1);
    if (!community.length) throw new NotFoundException('Active community not found.');
    return db.select({
      userId: schema.communityMembers.userId,
      role: schema.communityMembers.role,
      name: schema.users.name,
      email: schema.users.email,
    })
      .from(schema.communityMembers)
      .innerJoin(schema.users, eq(schema.communityMembers.userId, schema.users.id))
      .where(and(
        eq(schema.communityMembers.communityId, communityId),
        eq(schema.communityMembers.status, 'active'),
      ))
      .orderBy(asc(schema.users.name));
  }

  async assignCommunityOwner(requesterId: string, communityId: string, targetUserId: string) {
    await this.assertPlatformRole(requesterId, ['elevated_admin', 'superadmin']);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(communityId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)
    ) {
      throw new BadRequestException('Community and user IDs must be valid UUIDs.');
    }
    const db = this.dbService.getDb();
    const community = await db.select({ id: schema.communities.id, status: schema.communities.status })
      .from(schema.communities)
      .where(eq(schema.communities.id, communityId))
      .limit(1);
    if (!community.length || community[0].status !== 'active') {
      throw new NotFoundException('Active community not found.');
    }
    const target = await this.getAccountUserProfile(targetUserId);
    if (!target) throw new NotFoundException('Target user not found.');
    const mirroredTarget = await db.select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, targetUserId))
      .limit(1);
    if (!mirroredTarget.length) {
      await db.insert(schema.users).values({
        id: target.id,
        email: target.email,
        name: target.name,
        avatar: target.avatar,
        phone: target.phone,
        whatsappNumber: target.whatsappNumber,
        role: target.role,
      }).onConflictDoNothing({ target: schema.users.id });
    }
    const existing = await db.select({ id: schema.communityMembers.id })
      .from(schema.communityMembers)
      .where(and(
        eq(schema.communityMembers.communityId, communityId),
        eq(schema.communityMembers.userId, targetUserId),
      ))
      .limit(1);
    await db.transaction(async (tx) => {
      // A community has one designated owner. Previous owners remain active
      // members but lose owner-only permissions when the role is reassigned.
      await tx.update(schema.communityMembers)
        .set({ role: 'MEMBER' })
        .where(and(
          eq(schema.communityMembers.communityId, communityId),
          eq(schema.communityMembers.role, 'COMMUNITY_OWNER'),
          notInArray(schema.communityMembers.userId, [targetUserId]),
        ));
      if (existing.length) {
        await tx.update(schema.communityMembers)
          .set({ role: 'COMMUNITY_OWNER', status: 'active', approvedBy: requesterId })
          .where(and(
            eq(schema.communityMembers.communityId, communityId),
            eq(schema.communityMembers.userId, targetUserId),
          ));
      } else {
        await tx.insert(schema.communityMembers).values({
          communityId,
          userId: targetUserId,
          role: 'COMMUNITY_OWNER',
          status: 'active',
          invitedBy: requesterId,
          approvedBy: requesterId,
        });
      }
      await tx.insert(schema.auditLogs).values({
        actorId: requesterId,
        communityId,
        action: 'assign_community_owner',
        resourceType: 'community_member',
        resourceId: targetUserId,
        metadata: { targetUserId, targetRole: 'COMMUNITY_OWNER' },
        occurredAt: new Date(),
      });
    });

    // Mirror to Supabase through the service-role REST API so account-side
    // RLS/Realtime consumers stay aligned without requiring direct PostgreSQL.
    try {
      const accountRest = this.dbService.getAccountRestClient();
      const { error: demoteError } = await accountRest.from('community_members')
        .update({ role: 'MEMBER' })
        .eq('community_id', communityId)
        .eq('role', 'COMMUNITY_OWNER')
        .neq('user_id', targetUserId);
      if (demoteError) throw demoteError;

      const { data: accountMembership, error: membershipReadError } = await accountRest
        .from('community_members')
        .select('id')
        .eq('community_id', communityId)
        .eq('user_id', targetUserId)
        .maybeSingle();
      if (membershipReadError) throw membershipReadError;

      if (accountMembership) {
        const { error } = await accountRest.from('community_members')
          .update({ role: 'COMMUNITY_OWNER', status: 'active', approved_by: requesterId })
          .eq('id', accountMembership.id);
        if (error) throw error;
      } else {
        const { error } = await accountRest.from('community_members').insert({
          community_id: communityId,
          user_id: targetUserId,
          role: 'COMMUNITY_OWNER',
          status: 'active',
          invited_by: requesterId,
          approved_by: requesterId,
        });
        if (error) throw error;
      }
    } catch (error) {
      this.logger.error(`Supabase community-owner mirror failed for ${targetUserId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }

    try {
      await this.syncRingMembershipForUsers([targetUserId]);
    } catch (error) {
      this.logger.warn(`THE RING membership was not synchronized for community owner ${targetUserId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    return { success: true, communityId, userId: targetUserId, role: 'COMMUNITY_OWNER' };
  }

  async getAdminGroups(requesterId: string) {
    const platformRole = await this.getUserRole(requesterId);
    const db = this.dbService.getDb();
    let managedCommunityIds: string[] | null = null;
    if (platformRole !== 'elevated_admin' && platformRole !== 'superadmin') {
      const memberships = await db.select({ communityId: schema.communityMembers.communityId })
        .from(schema.communityMembers)
        .innerJoin(schema.communities, eq(schema.communityMembers.communityId, schema.communities.id))
        .where(and(
          eq(schema.communityMembers.userId, requesterId),
          eq(schema.communityMembers.status, 'active'),
          inArray(schema.communityMembers.role, ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN']),
          eq(schema.communities.status, 'active'),
        ));
      managedCommunityIds = Array.from(new Set<string>(memberships.map((item) => String(item.communityId))));
      if (!managedCommunityIds.length) {
        throw new ForbiddenException('Community Owner or Community Admin access is required to manage Sunday School teachers.');
      }
    }
    const rowsQuery = db.select({
      groupId: schema.groups.id,
      groupName: schema.groups.name,
      communityId: schema.communities.id,
      communityName: schema.communities.name,
      userId: schema.groupMembers.userId,
      role: schema.groupMembers.role,
      name: schema.users.name,
      email: schema.users.email,
    })
      .from(schema.groups)
      .innerJoin(schema.communities, eq(schema.groups.communityId, schema.communities.id))
      .leftJoin(schema.groupMembers, and(
        eq(schema.groupMembers.groupId, schema.groups.id),
        eq(schema.groupMembers.status, 'active'),
        inArray(schema.groupMembers.role, ['teacher', 'assistant_teacher']),
      ))
      .leftJoin(schema.users, eq(schema.groupMembers.userId, schema.users.id))
      .where(managedCommunityIds
        ? and(eq(schema.groups.status, 'active'), inArray(schema.groups.communityId, managedCommunityIds))
        : eq(schema.groups.status, 'active'))
      .orderBy(asc(schema.communities.name), asc(schema.groups.name));
    const rows = await rowsQuery;
    const grouped = new Map<number, {
      groupId: number; groupName: string; communityId: string; communityName: string;
      teachers: Array<{ userId: string; role: string; name: string | null; email: string | null }>;
    }>();
    for (const row of rows) {
      let group = grouped.get(row.groupId);
      if (!group) {
        group = { groupId: row.groupId, groupName: row.groupName, communityId: row.communityId,
          communityName: row.communityName, teachers: [] };
        grouped.set(row.groupId, group);
      }
      if (row.userId) group.teachers.push({
        userId: row.userId, role: row.role ?? 'teacher', name: row.name, email: row.email,
      });
    }
    return Array.from(grouped.values()).map((group) => ({
      ...group,
      currentTeacher: group.teachers.find((teacher) => teacher.role === 'teacher') ?? null,
      assistantTeachers: group.teachers.filter((teacher) => teacher.role === 'assistant_teacher'),
    }));
  }

  async getTeacherCandidates(requesterId: string, groupId: number) {
    const { communityId } = await this.assertCanManageGroupStaffing(requesterId, groupId);
    const db = this.dbService.getDb();
    return db.select({
      userId: schema.communityMembers.userId,
      role: schema.groupMembers.role,
      name: schema.users.name,
      email: schema.users.email,
    })
      .from(schema.communityMembers)
      .innerJoin(schema.users, eq(schema.communityMembers.userId, schema.users.id))
      .leftJoin(schema.groupMembers, and(
        eq(schema.groupMembers.groupId, groupId),
        eq(schema.groupMembers.userId, schema.communityMembers.userId),
      ))
      .where(and(
        eq(schema.communityMembers.communityId, communityId),
        eq(schema.communityMembers.status, 'active'),
      ))
      .orderBy(asc(schema.users.name));
  }

  async assignGroupTeacher(
    requesterId: string,
    groupId: number,
    targetUserId: string,
    targetRole: 'teacher' | 'assistant_teacher' = 'teacher',
  ) {
    const { communityId } = await this.assertCanManageGroupStaffing(requesterId, groupId);
    if (!Number.isSafeInteger(groupId) || groupId < 1 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId) ||
      !['teacher', 'assistant_teacher'].includes(targetRole)) {
      throw new BadRequestException('Group, user, or teacher role is invalid.');
    }
    const db = this.dbService.getDb();
    const communityMember = await db.select({ id: schema.communityMembers.id })
      .from(schema.communityMembers)
      .where(and(
        eq(schema.communityMembers.communityId, communityId),
        eq(schema.communityMembers.userId, targetUserId),
        eq(schema.communityMembers.status, 'active'),
      )).limit(1);
    if (!communityMember.length) throw new ForbiddenException('A Sunday School administrator must be an active member of the group community.');
    const target = await this.getAccountUserProfile(targetUserId);
    if (!target) throw new NotFoundException('Target user not found.');
    const existing = await db.select({ id: schema.groupMembers.id }).from(schema.groupMembers)
      .where(and(eq(schema.groupMembers.groupId, groupId), eq(schema.groupMembers.userId, targetUserId))).limit(1);
    await db.transaction(async (tx) => {
      if (targetRole === 'teacher') {
        // Keep one lead teacher; previous lead teachers become assistants.
        await tx.update(schema.groupMembers)
          .set({ role: 'assistant_teacher' })
          .where(and(
            eq(schema.groupMembers.groupId, groupId),
            eq(schema.groupMembers.role, 'teacher'),
            eq(schema.groupMembers.status, 'active'),
            notInArray(schema.groupMembers.userId, [targetUserId]),
          ));
      }
      if (existing.length) {
        await tx.update(schema.groupMembers)
          .set({ role: targetRole, status: 'active', invitedBy: requesterId })
          .where(and(eq(schema.groupMembers.groupId, groupId), eq(schema.groupMembers.userId, targetUserId)));
      } else {
        await tx.insert(schema.groupMembers).values({
          groupId, userId: targetUserId, role: targetRole, status: 'active', invitedBy: requesterId,
        });
      }
      await tx.insert(schema.auditLogs).values({
        actorId: requesterId,
        groupId,
        communityId,
        action: 'assign_group_teacher_role',
        resourceType: 'group_member',
        resourceId: targetUserId,
        metadata: { targetUserId, targetRole },
        occurredAt: new Date(),
      });
    });
    return { success: true, groupId, userId: targetUserId, role: targetRole };
  }

  async removeGroupTeacher(requesterId: string, groupId: number, targetUserId: string) {
    const { communityId } = await this.assertCanManageGroupStaffing(requesterId, groupId);
    if (!Number.isSafeInteger(groupId) || groupId < 1 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
      throw new BadRequestException('Group and user IDs are invalid.');
    }
    const db = this.dbService.getDb();
    const existing = await db.select({
      id: schema.groupMembers.id,
      role: schema.groupMembers.role,
      status: schema.groupMembers.status,
    })
      .from(schema.groupMembers)
      .where(and(eq(schema.groupMembers.groupId, groupId), eq(schema.groupMembers.userId, targetUserId)))
      .limit(1);
    if (!existing.length || existing[0].status !== 'active' || !['teacher', 'assistant_teacher'].includes(existing[0].role)) {
      throw new NotFoundException('Active Sunday School administrator assignment not found.');
    }
    await db.transaction(async (tx) => {
      await tx.update(schema.groupMembers)
        .set({ role: 'student', status: 'active' })
        .where(and(eq(schema.groupMembers.groupId, groupId), eq(schema.groupMembers.userId, targetUserId)));
      if (existing[0].role === 'teacher') {
        const nextLead = await tx.select({ userId: schema.groupMembers.userId })
          .from(schema.groupMembers)
          .where(and(
            eq(schema.groupMembers.groupId, groupId),
            eq(schema.groupMembers.role, 'assistant_teacher'),
            eq(schema.groupMembers.status, 'active'),
          ))
          .orderBy(asc(schema.groupMembers.joinedAt))
          .limit(1);
        if (nextLead.length) {
          await tx.update(schema.groupMembers)
            .set({ role: 'teacher' })
            .where(and(
              eq(schema.groupMembers.groupId, groupId),
              eq(schema.groupMembers.userId, nextLead[0].userId),
            ));
        }
      }
      await tx.insert(schema.auditLogs).values({
        actorId: requesterId,
        groupId,
        communityId,
        action: 'remove_group_teacher_role',
        resourceType: 'group_member',
        resourceId: targetUserId,
        metadata: { targetUserId, previousRole: existing[0].role },
        occurredAt: new Date(),
      });
    });
    return { success: true, groupId, userId: targetUserId, role: 'student' };
  }

  async getCommunityMembers(requesterId: string, communityId: string) {
    if (typeof communityId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(communityId)) {
      throw new BadRequestException('Community ID must be a valid UUID.');
    }
    const db = this.dbService.getDb();
    const requesterRole = await this.getUserRole(requesterId);
    const membership = await db
      .select({ id: schema.communityMembers.id, role: schema.communityMembers.role })
      .from(schema.communityMembers)
      .where(and(
        eq(schema.communityMembers.communityId, communityId),
        eq(schema.communityMembers.userId, requesterId),
        eq(schema.communityMembers.status, 'active'),
      ))
      .limit(1);
    if (!['admin', 'elevated_admin', 'superadmin'].includes(requesterRole) && !['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(membership[0]?.role ?? '')) {
      throw new ForbiddenException('Community leader access is required to view the member directory.');
    }
    return db
      .select({
        id: schema.communityMembers.id,
        userId: schema.communityMembers.userId,
        role: schema.communityMembers.role,
        joinedAt: schema.communityMembers.joinedAt,
        name: schema.users.name,
        email: schema.users.email,
        avatar: schema.users.avatar,
      })
      .from(schema.communityMembers)
      .innerJoin(schema.users, eq(schema.communityMembers.userId, schema.users.id))
      .where(
        and(
          eq(schema.communityMembers.communityId, communityId),
          eq(schema.communityMembers.status, 'active'),
        ),
      )
      .orderBy(asc(schema.users.name));
  }

  // ─── Slack-like Chat & Direct Messages ─────────────────────────────────────
  async sendChatMessage(
    senderId: string,
    data: {
      channelType: 'general' | 'community' | 'group' | 'dm' | 'leadership';
      communityId?: string;
      groupId?: number;
      receiverId?: string;
      content: string;
      mediaUrl?: string;
      isAnnouncement?: boolean;
      isEncrypted?: boolean;
    },
  ) {
    const db = this.dbService.getDb();
    const senderRole = await this.getUserRole(senderId);
    const platformAdmin = ['admin', 'elevated_admin', 'superadmin'].includes(senderRole);

    if (!['general', 'community', 'group', 'dm', 'leadership'].includes(data.channelType)) {
      throw new BadRequestException('Unsupported chat channel type.');
    }
    if (!data.content?.trim() || data.content.length > 10000) {
      throw new BadRequestException('Message content must be between 1 and 10,000 characters.');
    }
    if (data.mediaUrl) {
      try {
        const media = new URL(data.mediaUrl);
        if (media.protocol !== 'https:' || media.username || media.password || data.mediaUrl.length > 2048) {
          throw new Error('invalid');
        }
      } catch {
        throw new BadRequestException('A valid HTTPS media URL is required.');
      }
    }
    if (
      (data.isAnnouncement !== undefined && typeof data.isAnnouncement !== 'boolean') ||
      (data.isEncrypted !== undefined && typeof data.isEncrypted !== 'boolean')
    ) {
      throw new BadRequestException('Message flags must be boolean values.');
    }

    if (data.channelType === 'general' && !platformAdmin) {
      throw new ForbiddenException('Only platform administrators can post to the general channel.');
    }
    if (data.channelType === 'leadership' && !platformAdmin) {
      throw new ForbiddenException('Leadership channel access is restricted to platform administrators.');
    }

    if (data.channelType === 'group') {
      if (!Number.isSafeInteger(data.groupId) || data.groupId! < 1) throw new BadRequestException('A valid groupId is required for group messages.');
      const groupRows = await db.select().from(schema.groups).where(eq(schema.groups.id, data.groupId)).limit(1);
      const group = groupRows[0];
      if (!group || group.status !== 'active') throw new NotFoundException('Active group not found.');
      const membership = await db.select({ id: schema.groupMembers.id, role: schema.groupMembers.role })
        .from(schema.groupMembers)
        .where(and(
          eq(schema.groupMembers.groupId, data.groupId),
          eq(schema.groupMembers.userId, senderId),
          eq(schema.groupMembers.status, 'active'),
        )).limit(1);
      const communityMembership = await db.select({ role: schema.communityMembers.role })
        .from(schema.communityMembers)
        .where(and(
          eq(schema.communityMembers.communityId, group.communityId),
          eq(schema.communityMembers.userId, senderId),
          eq(schema.communityMembers.status, 'active'),
        )).limit(1);
      const isCommunityLeader = ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(communityMembership[0]?.role ?? '');
      if (!membership.length && !platformAdmin && !isCommunityLeader) {
        throw new ForbiddenException('You must be an active group or community administrator to post here.');
      }
      if (group.onlyAdminsCanPost && !platformAdmin && !isCommunityLeader && !['teacher', 'assistant_teacher'].includes(membership[0]?.role ?? '')) {
        throw new ForbiddenException('Only group or community administrators can post in this group.');
      }
    }

    if (data.channelType === 'community') {
      if (!data.communityId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.communityId)) {
        throw new BadRequestException('A valid communityId is required for community messages.');
      }
      const activeCommunity = await db.select({ id: schema.communities.id })
        .from(schema.communities)
        .where(and(
          eq(schema.communities.id, data.communityId),
          eq(schema.communities.status, 'active'),
        )).limit(1);
      if (!activeCommunity.length) throw new NotFoundException('Active community not found.');
      const membership = await db.select({ id: schema.communityMembers.id })
        .from(schema.communityMembers)
        .where(and(
          eq(schema.communityMembers.communityId, data.communityId),
          eq(schema.communityMembers.userId, senderId),
          eq(schema.communityMembers.status, 'active'),
        )).limit(1);
      if (!membership.length && !platformAdmin) {
        throw new ForbiddenException('You must be an active community member to post here.');
      }
    }

    if (data.channelType === 'dm') {
      if (
        !data.receiverId ||
        data.receiverId === senderId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.receiverId)
      ) {
        throw new BadRequestException('A valid, different receiverId is required for direct messages.');
      }
      const receiver = await db.select({ id: schema.users.id }).from(schema.users)
        .where(eq(schema.users.id, data.receiverId)).limit(1);
      if (!receiver.length) throw new NotFoundException('Message recipient not found.');
    }

    const expiresAt =
      data.channelType === 'community' || data.channelType === 'group'
        ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        : null;

    const inserted = await db.insert(schema.chatMessages).values({
      channelType: data.channelType,
      communityId: data.communityId || null,
      groupId: data.groupId || null,
      senderId,
      receiverId: data.receiverId || null,
      content: data.content.trim(),
      mediaUrl: data.mediaUrl || null,
      isEncrypted: Boolean(data.isEncrypted),
      isAnnouncement: data.isAnnouncement || data.channelType === 'general',
      expiresAt,
    }).returning();

    const senderRows = await db.select({
      id: schema.users.id,
      name: schema.users.name,
      avatar: schema.users.avatar,
      role: schema.users.role,
    }).from(schema.users).where(eq(schema.users.id, senderId)).limit(1);

    return { success: true, message: inserted[0], sender: senderRows[0] || null };
  }

    async listChatMessages(
    userId: string,
    channelType: 'general' | 'community' | 'group' | 'dm' | 'leadership',
    options: {
      communityId?: string;
      groupId?: number;
      receiverId?: string;
      limit?: number;
    } = {},
  ) {
    const db = this.dbService.getDb();
    const userRole = await this.getUserRole(userId);
    const platformAdmin = ['admin', 'elevated_admin', 'superadmin'].includes(userRole);

    if (!['general', 'community', 'group', 'dm', 'leadership'].includes(channelType)) {
      throw new BadRequestException('Unsupported chat channel type.');
    }
    if (channelType === 'leadership' && !platformAdmin) {
      throw new ForbiddenException('Leadership channel access is restricted to platform administrators.');
    }
    if (channelType === 'community') {
      if (!options.communityId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.communityId)) {
        throw new BadRequestException('A valid communityId is required.');
      }
      const activeCommunity = await db.select({ id: schema.communities.id })
        .from(schema.communities)
        .where(and(
          eq(schema.communities.id, options.communityId),
          eq(schema.communities.status, 'active'),
        )).limit(1);
      if (!activeCommunity.length) throw new NotFoundException('Active community not found.');
      const membership = await db.select({ id: schema.communityMembers.id }).from(schema.communityMembers)
        .where(and(
          eq(schema.communityMembers.communityId, options.communityId),
          eq(schema.communityMembers.userId, userId),
          eq(schema.communityMembers.status, 'active'),
        )).limit(1);
      if (!membership.length && !platformAdmin) throw new ForbiddenException('You are not a member of this community.');
    }
    if (channelType === 'group') {
      if (!Number.isSafeInteger(options.groupId) || options.groupId! < 1) throw new BadRequestException('A valid groupId is required.');

      const groupRows = await db.select({
        communityId: schema.groups.communityId,
        status: schema.groups.status,
      }).from(schema.groups)
        .where(eq(schema.groups.id, options.groupId))
        .limit(1);
      const group = groupRows[0];
      if (!group || group.status !== 'active') throw new NotFoundException('Active group not found.');
      const membership = await db.select({ id: schema.groupMembers.id }).from(schema.groupMembers)
        .where(and(
          eq(schema.groupMembers.groupId, options.groupId),
          eq(schema.groupMembers.userId, userId),
          eq(schema.groupMembers.status, 'active'),
        )).limit(1);
      const communityMembership = await db.select({ role: schema.communityMembers.role })
        .from(schema.communityMembers)
        .where(and(
          eq(schema.communityMembers.communityId, group.communityId),
          eq(schema.communityMembers.userId, userId),
          eq(schema.communityMembers.status, 'active'),
        )).limit(1);
      const isCommunityLeader = ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(communityMembership[0]?.role ?? '');
      if (!membership.length && !platformAdmin && !isCommunityLeader) {
        throw new ForbiddenException('You are not a member or administrator of this group community.');
      }
    }
    if (channelType === 'dm') {
      if (
        !options.receiverId ||
        options.receiverId === userId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.receiverId)
      ) {
        throw new BadRequestException('A valid, different receiverId is required.');
      }
    }

    const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 100);
    let condition = and(
      eq(schema.chatMessages.channelType, channelType),
      eq(schema.chatMessages.isDeleted, false),
      or(
        sql`${schema.chatMessages.expiresAt} IS NULL`,
        sql`${schema.chatMessages.expiresAt} > NOW()`,
        eq(schema.chatMessages.isPinned, true),
        eq(schema.chatMessages.isKept, true),
      ),
    );

    if (channelType === 'community') {
      condition = and(condition, eq(schema.chatMessages.communityId, options.communityId!));
    } else if (channelType === 'group') {
      condition = and(condition, eq(schema.chatMessages.groupId, options.groupId!));
    } else if (channelType === 'dm') {
      condition = and(
        eq(schema.chatMessages.channelType, 'dm'),
        eq(schema.chatMessages.isDeleted, false),
        or(
          and(eq(schema.chatMessages.senderId, userId), eq(schema.chatMessages.receiverId, options.receiverId!)),
          and(eq(schema.chatMessages.senderId, options.receiverId!), eq(schema.chatMessages.receiverId, userId)),
        ),
      );
    }

    return db.select({
      id: schema.chatMessages.id,
      channelType: schema.chatMessages.channelType,
      communityId: schema.chatMessages.communityId,
      groupId: schema.chatMessages.groupId,
      senderId: schema.chatMessages.senderId,
      receiverId: schema.chatMessages.receiverId,
      content: schema.chatMessages.content,
      mediaUrl: schema.chatMessages.mediaUrl,
      isEncrypted: schema.chatMessages.isEncrypted,
      isPinned: schema.chatMessages.isPinned,
      isKept: schema.chatMessages.isKept,
      isAnnouncement: schema.chatMessages.isAnnouncement,
      expiresAt: schema.chatMessages.expiresAt,
      createdAt: schema.chatMessages.createdAt,
      senderName: schema.users.name,
      senderAvatar: schema.users.avatar,
      senderRole: schema.users.role,
    }).from(schema.chatMessages)
      .innerJoin(schema.users, eq(schema.chatMessages.senderId, schema.users.id))
      .where(condition)
      .orderBy(asc(schema.chatMessages.createdAt))
      .limit(limit);
  }

    async moderateMessage(
    userId: string,
    messageId: number,
    action: 'pin' | 'unpin' | 'delete' | 'keep' | 'unkeep',
  ) {
    if (!['pin', 'unpin', 'delete', 'keep', 'unkeep'].includes(action)) {
      throw new BadRequestException('Invalid moderation action.');
    }
    const db = this.dbService.getDb();
    const userRole = await this.getUserRole(userId);
    const platformAdmin = ['admin', 'elevated_admin', 'superadmin'].includes(userRole);

    const msgRows = await db.select().from(schema.chatMessages)
      .where(eq(schema.chatMessages.id, messageId)).limit(1);
    const msg = msgRows[0];
    if (!msg) throw new NotFoundException('Message not found.');

    const isSender = msg.senderId === userId;
    let scopedModerator = false;
    if (msg.groupId) {
      const member = await db.select({ role: schema.groupMembers.role }).from(schema.groupMembers)
        .where(and(
          eq(schema.groupMembers.groupId, msg.groupId),
          eq(schema.groupMembers.userId, userId),
          eq(schema.groupMembers.status, 'active'),
        )).limit(1);
      scopedModerator = ['teacher', 'assistant_teacher'].includes(member[0]?.role ?? '');
      const groupRows = await db.select({ communityId: schema.groups.communityId })
        .from(schema.groups).where(eq(schema.groups.id, msg.groupId)).limit(1);
      if (groupRows[0]) {
        const communityMember = await db.select({ role: schema.communityMembers.role })
          .from(schema.communityMembers)
          .where(and(
            eq(schema.communityMembers.communityId, groupRows[0].communityId),
            eq(schema.communityMembers.userId, userId),
            eq(schema.communityMembers.status, 'active'),
          )).limit(1);
        scopedModerator = scopedModerator || ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(communityMember[0]?.role ?? '');
      }
    } else if (msg.communityId) {
      const member = await db.select({ role: schema.communityMembers.role }).from(schema.communityMembers)
        .where(and(
          eq(schema.communityMembers.communityId, msg.communityId),
          eq(schema.communityMembers.userId, userId),
          eq(schema.communityMembers.status, 'active'),
        )).limit(1);
      scopedModerator = ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN'].includes(member[0]?.role ?? '');
    }

    if (action === 'delete' && !platformAdmin && !isSender && !scopedModerator) {
      throw new ForbiddenException('Not authorized to delete this message.');
    }
    if ((action === 'pin' || action === 'unpin') && !platformAdmin && !scopedModerator) {
      throw new ForbiddenException('Only platform or group/community moderators can pin messages.');
    }
    if ((action === 'keep' || action === 'unkeep') && !platformAdmin && !isSender && !scopedModerator) {
      throw new ForbiddenException('Not authorized to change message retention.');
    }

    if (action === 'delete') {
      await db.update(schema.chatMessages).set({ isDeleted: true, updatedAt: new Date() })
        .where(eq(schema.chatMessages.id, messageId));
      return { success: true, message: 'Message deleted.' };
    }
    if (action === 'keep' || action === 'unkeep') {
      const isKept = action === 'keep';
      await db.update(schema.chatMessages).set({ isKept, updatedAt: new Date() })
        .where(eq(schema.chatMessages.id, messageId));
      return { success: true, message: isKept ? 'Message saved permanently (auto-deletion exempted).' : 'Message unkept.', isKept };
    }

    const pinned = action === 'pin';
    await db.update(schema.chatMessages).set({ isPinned: pinned, updatedAt: new Date() })
      .where(eq(schema.chatMessages.id, messageId));
    return { success: true, message: pinned ? 'Message pinned (auto-deletion exempted).' : 'Message unpinned.' };
  }

    async toggleGroupAdminOnlyPosting(
    userId: string,
    groupId: number,
    onlyAdminsCanPost: boolean,
  ) {
    if (typeof onlyAdminsCanPost !== 'boolean') throw new BadRequestException('onlyAdminsCanPost must be boolean.');
    await this.assertCanManageGroup(userId, groupId);
    const db = this.dbService.getDb();
    await db
      .update(schema.groups)
      .set({ onlyAdminsCanPost, updatedAt: new Date() })
      .where(eq(schema.groups.id, groupId));

    return {
      success: true,
      groupId,
      onlyAdminsCanPost,
      message: onlyAdminsCanPost
        ? 'Admin-only posting enabled for this group.'
        : 'All group members can now post messages.',
    };
  }

  // ─── 7-Day Auto-Deletion Sweeper ───────────────────────────────────────────
  async cleanupExpiredChatMessages(requesterId: string) {
    await this.assertPlatformRole(requesterId, ['admin', 'superadmin']);
    const db = this.dbService.getDb();
    const purged = await db.delete(schema.chatMessages)
      .where(and(
        sql`${schema.chatMessages.expiresAt} IS NOT NULL`,
        sql`${schema.chatMessages.expiresAt} <= NOW()`,
        eq(schema.chatMessages.isPinned, false),
        eq(schema.chatMessages.isKept, false),
      ))
      .returning({ id: schema.chatMessages.id });
    return { success: true, purgedCount: purged.length };
  }

    // ─── Superadmin Cloudinary Backup Sync ─────────────────────────────────────
  private parseCloudinaryUrl(): { cloudName: string; apiKey: string; apiSecret: string } | null {
    const cloudName =
      this.configService.get<string>('integrations.cloudinaryCloudName') ||
      process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey =
      this.configService.get<string>('integrations.cloudinaryApiKey') ||
      process.env.CLOUDINARY_API_KEY;
    const apiSecret =
      this.configService.get<string>('integrations.cloudinaryApiSecret') ||
      process.env.CLOUDINARY_API_SECRET;
    if (cloudName && apiKey && apiSecret) return { cloudName, apiKey, apiSecret };

    const rawUrl =
      this.configService.get<string>('integrations.cloudinaryUrl') ||
      process.env.CLOUDINARY_URL;
    if (!rawUrl) return null;
    try {
      const parsed = new URL(rawUrl);
      return {
        apiKey: decodeURIComponent(parsed.username),
        apiSecret: decodeURIComponent(parsed.password),
        cloudName: parsed.hostname,
      };
    } catch {
      return null;
    }
  }

  async backupCommunityChatToCloudinary(requesterId: string, communityId: string) {
    if (typeof communityId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(communityId)) {
      throw new BadRequestException('Community ID must be a valid UUID.');
    }
    const requesterRole = await this.getUserRole(requesterId);
    if (requesterRole !== 'superadmin') {
      throw new ForbiddenException('Only superadmin can perform Cloudinary backup sync.');
    }

    const db = this.dbService.getDb();
    const commRows = await db
      .select()
      .from(schema.communities)
      .where(eq(schema.communities.id, communityId))
      .limit(1);

    const community = commRows[0];
    if (!community) throw new NotFoundException('Community not found.');

    const allMessages = await db
      .select({
        id: schema.chatMessages.id,
        channelType: schema.chatMessages.channelType,
        groupId: schema.chatMessages.groupId,
        senderId: schema.chatMessages.senderId,
        content: schema.chatMessages.content,
        mediaUrl: schema.chatMessages.mediaUrl,
        isEncrypted: schema.chatMessages.isEncrypted,
        isPinned: schema.chatMessages.isPinned,
        isAnnouncement: schema.chatMessages.isAnnouncement,
        createdAt: schema.chatMessages.createdAt,
        expiresAt: schema.chatMessages.expiresAt,
        senderName: schema.users.name,
        senderEmail: schema.users.email,
      })
      .from(schema.chatMessages)
      .innerJoin(schema.users, eq(schema.chatMessages.senderId, schema.users.id))
      .where(
        and(
          eq(schema.chatMessages.communityId, communityId),
          eq(schema.chatMessages.isDeleted, false),
        ),
      )
      .orderBy(asc(schema.chatMessages.createdAt));

    const timestamp = new Date().toISOString();
    const backupPayload = {
      backupTimestamp: timestamp,
      communityId: community.id,
      communityName: community.name,
      slug: community.slug,
      totalMessages: allMessages.length,
      messages: allMessages,
    };

    const backupJsonString = JSON.stringify(backupPayload, null, 2);
    const backupFileName = `backup_${community.slug}_${Date.now()}`;

    const parsedCreds = this.parseCloudinaryUrl();
    const cloudName =
      this.configService.get<string>('integrations.cloudinaryCloudName') ||
      process.env.CLOUDINARY_CLOUD_NAME ||
      parsedCreds?.cloudName;
    const apiKey =
      this.configService.get<string>('integrations.cloudinaryApiKey') ||
      process.env.CLOUDINARY_API_KEY ||
      parsedCreds?.apiKey;
    const apiSecret =
      this.configService.get<string>('integrations.cloudinaryApiSecret') ||
      process.env.CLOUDINARY_API_SECRET ||
      parsedCreds?.apiSecret;

    let backupUrl = '';
    let cloudinarySynced = false;

    if (cloudName && apiKey && apiSecret) {
      try {
        const uploadTimestamp = Math.floor(Date.now() / 1000);
        const folder = `daily-love-backups/${community.slug}`;
        const stringToSign = `folder=${folder}&public_id=${backupFileName}&timestamp=${uploadTimestamp}${apiSecret}`;
        const signature = crypto.createHash('sha1').update(stringToSign).digest('hex');

        const formData = new FormData();
        const base64Data = Buffer.from(backupJsonString).toString('base64');
        formData.append('file', `data:application/json;base64,${base64Data}`);
        formData.append('api_key', apiKey);
        formData.append('timestamp', String(uploadTimestamp));
        formData.append('folder', folder);
        formData.append('public_id', backupFileName);
        formData.append('signature', signature);

        const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/raw/upload`, {
          method: 'POST',
          body: formData,
        });

        if (res.ok) {
          const cloudRes = (await res.json()) as any;
          backupUrl = cloudRes.secure_url || cloudRes.url;
          cloudinarySynced = true;
        } else {
          const errText = await res.text();
          this.logger.error(`Cloudinary raw upload error: ${errText}`);
          backupUrl = `https://res.cloudinary.com/${cloudName}/raw/upload/v${uploadTimestamp}/${folder}/${backupFileName}.json`;
        }
      } catch (err: any) {
        this.logger.error(`Cloudinary backup sync failed: ${err.message}`);
        backupUrl = `https://res.cloudinary.com/${cloudName || 'dailylove'}/raw/upload/${backupFileName}.json`;
      }
    } else {
      backupUrl = `https://res.cloudinary.com/cloud-archive/daily-love-backups/${backupFileName}.json`;
    }

    await db.insert(schema.auditLogs).values({
      communityId,
      actorId: requesterId,
      action: 'cloudinary_chat_backup',
      resourceType: 'community_chat',
      resourceId: communityId,
      metadata: {
        messageCount: allMessages.length,
        backupUrl,
        cloudinarySynced,
      },
      occurredAt: new Date(),
    });

    return {
      success: true,
      message: `Chat backup created with ${allMessages.length} messages.`,
      backupUrl,
      totalMessages: allMessages.length,
      timestamp,
      communityName: community.name,
      cloudinarySynced,
    };
  }
}
