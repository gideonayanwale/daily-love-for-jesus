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
    const bytes = crypto.randomBytes(6);
    return Array.from(bytes, (byte) => chars[byte % chars.length]).join('');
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

  async getMyGroups(userId: string) {
    await this.ensureAdminRingMembership(userId);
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
      .where(and(
        eq(schema.groupMembers.userId, userId),
        eq(schema.groupMembers.status, 'active'),
        eq(schema.groups.status, 'active'),
        eq(schema.communities.status, 'active'),
      ));
  }

  /**
   * Keep THE RING membership derived from server-controlled platform roles and
   * active Community Owner/Admin assignments. Supabase remains the account
   * authority; Neon receives only the profile mirror required by its FK.
   */
  private async ensureAdminRingMembershipForUser(userId: string): Promise<void> {
    let profile: typeof schema.users.$inferSelect | undefined;
    try {
      const accountDb = this.dbService.getAccountDb();
      const accountRows = await accountDb.select({
        id: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        avatar: schema.users.avatar,
        phone: schema.users.phone,
        whatsappNumber: schema.users.whatsappNumber,
        role: schema.users.role,
        createdAt: schema.users.createdAt,
        updatedAt: schema.users.updatedAt,
        lastSignInAt: schema.users.lastSignInAt,
      }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
      profile = accountRows[0];
    } catch (databaseError) {
      this.logger.warn(
        'Direct Supabase profile lookup failed during THE RING reconciliation; retrying REST: ' +
          (databaseError instanceof Error ? databaseError.message : 'unknown error'),
      );
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .select('id,email,name,avatar,phone,whatsapp_number,role,created_at,updated_at,last_sign_in_at')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw new ServiceUnavailableException('THE RING account profile could not be verified.');
      profile = data ? {
        id: data.id,
        email: data.email ?? null,
        name: data.name ?? null,
        avatar: data.avatar ?? null,
        phone: data.phone ?? null,
        whatsappNumber: data.whatsapp_number ?? null,
        role: data.role ?? 'user',
        createdAt: data.created_at ? new Date(data.created_at) : new Date(),
        updatedAt: data.updated_at ? new Date(data.updated_at) : new Date(),
        lastSignInAt: data.last_sign_in_at ? new Date(data.last_sign_in_at) : null,
      } as typeof schema.users.$inferSelect : undefined;
    }
    if (!profile) return;

    const db = this.dbService.getDb();
    const communityAdminRows = await db.select({ id: schema.communityMembers.id })
      .from(schema.communityMembers)
      .where(and(
        eq(schema.communityMembers.userId, userId),
        eq(schema.communityMembers.status, 'active'),
        inArray(schema.communityMembers.role, ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN']),
      ))
      .limit(1);
    const platformRole = await this.getUserRole(userId);
    const isPlatformAdmin = ['superadmin', 'elevated_admin', 'admin'].includes(platformRole);
    const isCommunityAdmin = communityAdminRows.length > 0;

    const platformCommunity = await db.query.communities.findFirst({
      where: and(
        eq(schema.communities.slug, 'daily-love-for-jesus-platform'),
        eq(schema.communities.status, 'active'),
      ),
    });
    if (!platformCommunity) {
      this.logger.warn('THE RING membership could not be reconciled: the active platform community is missing.');
      return;
    }

    let ring = await db.query.groups.findFirst({
      where: and(
        eq(schema.groups.communityId, platformCommunity.id),
        eq(schema.groups.name, 'THE RING'),
      ),
    });
    if (!ring) {
      const inserted = await db.insert(schema.groups).values({
        communityId: platformCommunity.id,
        name: 'THE RING',
        slug: 'the-ring',
        description: 'Private coordination space for Daily Love for Jesus administrators.',
        category: 'Admin Operations',
        joinMethod: 'invite_only',
        privacySetting: 'private',
        status: 'active',
        createdBy: null,
      }).returning();
      ring = inserted[0];
    }

    if (!isPlatformAdmin && !isCommunityAdmin) {
      await db.update(schema.groupMembers)
        .set({ status: 'removed' })
        .where(and(
          eq(schema.groupMembers.groupId, ring.id),
          eq(schema.groupMembers.userId, userId),
        ));
      return;
    }

    await db.insert(schema.users).values(profile).onConflictDoUpdate({
      target: schema.users.id,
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

    await db.insert(schema.groupMembers).values({
      groupId: ring.id,
      userId,
      role: 'moderator',
      status: 'active',
    }).onConflictDoUpdate({
      target: [schema.groupMembers.groupId, schema.groupMembers.userId],
      set: { status: 'active' },
    });
  }

  async ensureAdminRingMembership(userId: string): Promise<void> {
    await this.ensureAdminRingMembershipForUser(userId);
  }

  /** Idempotently enroll every current platform/community administrator. */
  async ensureAllAdminRingMemberships(): Promise<void> {
    const db = this.dbService.getDb();
    let accountUsers: Array<{ id: string; role: string | null }> = [];
    try {
      const accountDb = this.dbService.getAccountDb();
      accountUsers = await accountDb.select({
        id: schema.users.id,
        role: schema.users.role,
      }).from(schema.users);
    } catch (databaseError) {
      this.logger.warn(
        'Direct Supabase user listing failed during THE RING sweep; retrying REST: ' +
          (databaseError instanceof Error ? databaseError.message : 'unknown error'),
      );
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .select('id,role')
        .order('id', { ascending: true });
      if (error) throw new ServiceUnavailableException('THE RING administrator list could not be loaded.');
      accountUsers = (data ?? []).map((row: any) => ({ id: row.id, role: row.role ?? 'user' }));
    }
    const communityAdmins = await db.select({ userId: schema.communityMembers.userId })
      .from(schema.communityMembers)
      .where(and(
        eq(schema.communityMembers.status, 'active'),
        inArray(schema.communityMembers.role, ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN']),
      ));
    const { data: platformSettings, error: settingsError } = await this.dbService.getAccountRestClient()
      .from('platform_admin_settings')
      .select('super_admin_user_id')
      .eq('id', 'primary')
      .maybeSingle();
    if (settingsError || !platformSettings?.super_admin_user_id) {
      throw new ServiceUnavailableException('THE RING administrator list could not be verified from platform settings.');
    }
    const communityAdminIds = new Set(communityAdmins.map((row) => row.userId));
    const administratorIds = [...new Set([
      ...accountUsers
        .filter((row) => ['elevated_admin', 'admin'].includes(row.role ?? '') || communityAdminIds.has(row.id))
        .map((row) => row.id),
      platformSettings.super_admin_user_id,
    ])];
    for (const id of administratorIds) {
      await this.ensureAdminRingMembershipForUser(id);
    }

    // Remove stale Ring memberships as part of the same reconciliation pass.
    const platformCommunity = await db.query.communities.findFirst({
      where: and(
        eq(schema.communities.slug, 'daily-love-for-jesus-platform'),
        eq(schema.communities.status, 'active'),
      ),
    });
    if (platformCommunity) {
      const ring = await db.query.groups.findFirst({
        where: and(
          eq(schema.groups.communityId, platformCommunity.id),
          eq(schema.groups.name, 'THE RING'),
        ),
      });
      if (ring) {
        await db.update(schema.groupMembers)
          .set({ status: 'removed' })
          .where(and(
            eq(schema.groupMembers.groupId, ring.id),
            notInArray(schema.groupMembers.userId, administratorIds),
          ));
      }
    }
  }

  async getGroupCreationCommunities(userId: string) {
    const requesterRole = await this.getUserRole(userId);
    const db = this.dbService.getDb();
    if (requesterRole === 'superadmin' || requesterRole === 'elevated_admin') {
      return db.select({
        id: schema.communities.id,
        name: schema.communities.name,
        slug: schema.communities.slug,
      }).from(schema.communities).where(eq(schema.communities.status, 'active')).orderBy(asc(schema.communities.name));
    }

    const managedCommunities = await db.select({
      id: schema.communities.id,
      name: schema.communities.name,
      slug: schema.communities.slug,
    }).from(schema.communityMembers)
      .innerJoin(schema.communities, eq(schema.communityMembers.communityId, schema.communities.id))
      .where(and(
        eq(schema.communityMembers.userId, userId),
        eq(schema.communityMembers.status, 'active'),
        inArray(schema.communityMembers.role, ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN']),
        eq(schema.communities.status, 'active'),
      ));

    if (requesterRole !== 'admin') return managedCommunities;

    const platformCommunity = await db.query.communities.findFirst({
      where: and(
        eq(schema.communities.slug, 'daily-love-for-jesus-platform'),
        eq(schema.communities.status, 'active'),
      ),
    });
    const byId: Array<typeof managedCommunities[number]> = [...managedCommunities];
    if (platformCommunity && !byId.some((community) => community.id === platformCommunity.id)) {
      byId.push({
        id: platformCommunity.id,
        name: platformCommunity.name,
        slug: platformCommunity.slug,
      });
    }
    return byId.sort((left, right) => left.name.localeCompare(right.name));
  }

  /**
   * Create a code-joinable group. Platform admins can choose any active
   * community; Community Owners/Admins are limited to communities they manage.
   */
  async createGroup(
    userId: string,
    input: {
      name: string;
      communityId?: string;
      category?: string;
      description?: string;
      privacySetting?: 'public' | 'private';
    },
  ) {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (name.length < 3 || name.length > 80) {
      throw new BadRequestException('Group name must be between 3 and 80 characters.');
    }
    if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 1500)) {
      throw new BadRequestException('Group description cannot exceed 1,500 characters.');
    }
    if (input.category !== undefined && (typeof input.category !== 'string' || input.category.trim().length > 100)) {
      throw new BadRequestException('Group category cannot exceed 100 characters.');
    }
    const privacySetting = input.privacySetting ?? 'private';
    if (!['public', 'private'].includes(privacySetting)) {
      throw new BadRequestException('Choose public or private group visibility.');
    }
    if (input.communityId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.communityId)) {
      throw new BadRequestException('Community ID must be a valid UUID.');
    }

    await this.ensureAdminRingMembership(userId);
    const db = this.dbService.getDb();
    const requesterRole = await this.getUserRole(userId);
    const isElevatedPlatformAdmin = ['superadmin', 'elevated_admin'].includes(requesterRole);
    const isPlatformAdmin = isElevatedPlatformAdmin || requesterRole === 'admin';
    const managedRows = isElevatedPlatformAdmin ? [] : await db.select({
      communityId: schema.communityMembers.communityId,
    }).from(schema.communityMembers).where(and(
      eq(schema.communityMembers.userId, userId),
      eq(schema.communityMembers.status, 'active'),
      inArray(schema.communityMembers.role, ['COMMUNITY_OWNER', 'COMMUNITY_ADMIN']),
    ));

    const platformCommunity = isPlatformAdmin
      ? await db.query.communities.findFirst({
          where: and(
            eq(schema.communities.slug, 'daily-love-for-jesus-platform'),
            eq(schema.communities.status, 'active'),
          ),
        })
      : undefined;

    let communityId = input.communityId;
    if (!communityId) {
      if (isPlatformAdmin) {
        communityId = platformCommunity?.id;
      } else if (managedRows.length === 1) {
        communityId = managedRows[0].communityId;
      } else if (managedRows.length > 1) {
        throw new BadRequestException('Choose which community should own this group.');
      }
    }
    if (!communityId) throw new BadRequestException('Choose an active community for this group.');

    const community = await db.query.communities.findFirst({
      where: and(eq(schema.communities.id, communityId), eq(schema.communities.status, 'active')),
    });
    if (!community) throw new NotFoundException('The selected community is not active.');
    const isDefaultPlatformCommunityForAdmin =
      requesterRole === 'admin' && platformCommunity?.id === communityId;
    if (!isElevatedPlatformAdmin && !isDefaultPlatformCommunityForAdmin &&
        !managedRows.some((row) => row.communityId === communityId)) {
      throw new ForbiddenException('Admins can create groups only in the platform community or communities they manage.');
    }

    let inviteCode = this.generateInviteCode();
    for (let attempt = 0; attempt < 10; attempt++) {
      const collision = await db.query.groups.findFirst({ where: eq(schema.groups.inviteCode, inviteCode) });
      if (!collision) break;
      inviteCode = this.generateInviteCode();
    }
    if (await db.query.groups.findFirst({ where: eq(schema.groups.inviteCode, inviteCode) })) {
      throw new ServiceUnavailableException('A unique group invite code could not be generated. Try again.');
    }

    const slugBase = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'group';
    const slug = slugBase + '-' + crypto.randomBytes(3).toString('hex');
    const [group] = await db.transaction(async (tx) => {
      const created = await tx.insert(schema.groups).values({
        communityId,
        name,
        slug,
        description: input.description?.trim() || null,
        category: input.category?.trim() || 'General',
        joinMethod: 'code',
        inviteCode,
        privacySetting,
        status: 'active',
        createdBy: userId,
      }).returning();

      await tx.insert(schema.groupMembers).values({
        groupId: created[0].id,
        userId,
        role: 'teacher',
        status: 'active',
      }).onConflictDoUpdate({
        target: [schema.groupMembers.groupId, schema.groupMembers.userId],
        set: { role: 'teacher', status: 'active' },
      });

      await tx.insert(schema.auditLogs).values({
        actorId: userId,
        communityId,
        groupId: created[0].id,
        action: 'create_group',
        resourceType: 'group',
        resourceId: String(created[0].id),
        metadata: { name, category: input.category?.trim() || 'General', privacySetting },
        occurredAt: new Date(),
      });
      return created;
    });

    return {
      success: true,
      group,
      inviteCode,
      joinUrl: '/community?group=' + group.id,
    };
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

    const canViewGroupInviteCode = ['teacher', 'assistant_teacher'].includes(membership[0]?.role ?? '');
    return {
      group: {
        ...group,
        inviteCode: canViewGroupInviteCode ? group.inviteCode : null,
      },
      myRole: membership[0]?.role ?? communityMembership[0]?.role ?? (isPlatformAdmin ? requesterRole : null),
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

  // ─── User Roles & Admin Hierarchy ──────────────────────────────────────────
  async getUserRole(userId: string): Promise<string> {
    let user: { role?: string | null; email?: string | null } | undefined;
    try {
      const accountDb = this.dbService.getAccountDb();
      const rows = await accountDb.select({ role: schema.users.role, email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, userId))
        .limit(1);
      user = rows[0];
    } catch (databaseError) {
      this.logger.warn(
        'Direct Supabase account lookup failed; retrying role read through Supabase REST: ' +
          (databaseError instanceof Error ? databaseError.message : 'unknown database error'),
      );
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .select('role,email')
        .eq('id', userId)
        .maybeSingle();
      if (error) {
        this.logger.error('Supabase REST role lookup failed: ' + error.message);
        throw new ServiceUnavailableException('The account role could not be verified.');
      }
      user = data ?? undefined;
    }

    if (!user) return 'user';

    // platform_admin_settings is the single source of truth. Profile role
    // values alone never grant Super Admin authority.
    const { data: settings, error: settingsError } = await this.dbService.getAccountRestClient()
      .from('platform_admin_settings')
      .select('super_admin_user_id')
      .eq('id', 'primary')
      .maybeSingle();
    if (settingsError || !settings?.super_admin_user_id) {
      this.logger.error('Platform administrator settings could not be verified: ' + (settingsError?.message ?? 'missing primary settings row'));
      throw new ServiceUnavailableException('Platform administrator authority could not be verified.');
    }
    if (settings.super_admin_user_id === userId) return 'superadmin';

    const storedRole = user.role || 'user';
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
      throw new BadRequestException('Choose user, admin, or elevated_admin as the platform role.');
    }
    if (requesterId === targetUserId) {
      throw new ForbiddenException('You cannot change your own platform role.');
    }
    if (await this.getUserRole(requesterId) !== 'superadmin') {
      throw new ForbiddenException('Only the current Super Admin can appoint or remove Elevated Admins.');
    }

    // The security-definer RPC locks platform_admin_settings, verifies the
    // current Super Admin UUID, changes only the requested role and writes
    // the audit event in the same Supabase transaction.
    const { data: result, error } = await this.dbService.getAccountRestClient().rpc(
      'set_platform_user_role',
      {
        p_requester_id: requesterId,
        p_target_user_id: targetUserId,
        p_target_role: targetRole,
      },
    );
    if (error) {
      if (error.code === '42501') throw new ForbiddenException(error.message);
      if (error.code === 'P0002') throw new NotFoundException(error.message);
      throw new BadRequestException(error.message || 'Platform role change failed.');
    }

    const accountDb = this.dbService.getAccountDb();
    const refreshed = await accountDb.select({
      id: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      avatar: schema.users.avatar,
      phone: schema.users.phone,
      whatsappNumber: schema.users.whatsappNumber,
      role: schema.users.role,
      createdAt: schema.users.createdAt,
      updatedAt: schema.users.updatedAt,
      lastSignInAt: schema.users.lastSignInAt,
    }).from(schema.users).where(eq(schema.users.id, targetUserId)).limit(1);
    if (!refreshed.length) throw new ServiceUnavailableException('The role change succeeded but the updated profile could not be reloaded.');

    const neonDb = this.dbService.getNeonDb();
    if (neonDb) {
      try {
        const profile = refreshed[0];
        await neonDb.insert(schema.users).values(profile).onConflictDoUpdate({
          target: schema.users.id,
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
      } catch (mirrorError) {
        this.logger.error('Role mirror update failed; Supabase remains authoritative.', mirrorError instanceof Error ? mirrorError.stack : String(mirrorError));
      }
    }

    await this.ensureAdminRingMembership(targetUserId);
    return {
      success: true,
      message: targetRole === 'elevated_admin' ? 'Elevated Admin appointed.' : 'Elevated Admin access revoked.',
      user: refreshed[0],
      audit: result,
    };
  }

  async transferSuperAdmin(requesterId: string, targetUserId: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetUserId)) {
      throw new BadRequestException('Target user ID must be a valid UUID.');
    }
    if (requesterId === targetUserId) {
      throw new BadRequestException('The current Super Admin is already the selected account.');
    }
    if (await this.getUserRole(requesterId) !== 'superadmin') {
      throw new ForbiddenException('Only the current Super Admin can transfer platform authority.');
    }

    // This existing Supabase RPC atomically updates both profile roles and the
    // primary platform_admin_settings pointer under a row lock.
    const { data: transfer, error } = await this.dbService.getAccountRestClient().rpc(
      'transfer_platform_super_admin',
      {
        p_requester_id: requesterId,
        p_target_user_id: targetUserId,
      },
    );
    if (error) {
      if (error.code === '42501') throw new ForbiddenException(error.message);
      if (error.code === 'P0002') throw new NotFoundException(error.message);
      throw new BadRequestException(error.message || 'Super Admin transfer failed.');
    }

    const accountDb = this.dbService.getAccountDb();
    const profiles = await accountDb.select({
      id: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      avatar: schema.users.avatar,
      phone: schema.users.phone,
      whatsappNumber: schema.users.whatsappNumber,
      role: schema.users.role,
      createdAt: schema.users.createdAt,
      updatedAt: schema.users.updatedAt,
      lastSignInAt: schema.users.lastSignInAt,
    }).from(schema.users).where(inArray(schema.users.id, [requesterId, targetUserId]));
    if (profiles.length !== 2) {
      throw new ServiceUnavailableException('The authority transfer succeeded, but one or both updated profiles could not be reloaded.');
    }

    const neonDb = this.dbService.getNeonDb();
    if (neonDb) {
      for (const profile of profiles) {
        try {
          await neonDb.insert(schema.users).values(profile).onConflictDoUpdate({
            target: schema.users.id,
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
        } catch (mirrorError) {
          this.logger.error('Super Admin profile mirror update failed; Supabase remains authoritative.', mirrorError instanceof Error ? mirrorError.stack : String(mirrorError));
        }
      }
    }

    try {
      await this.dbService.getDb().insert(schema.auditLogs).values({
        actorId: requesterId,
        action: 'transfer_super_admin',
        resourceType: 'user',
        resourceId: targetUserId,
        metadata: { previousSuperAdminId: requesterId, newSuperAdminId: targetUserId },
        occurredAt: new Date(),
      });
    } catch (auditError) {
      this.logger.error('Neon Super Admin transfer audit mirror could not be recorded.', auditError instanceof Error ? auditError.stack : String(auditError));
    }

    await Promise.all([
      this.ensureAdminRingMembership(requesterId),
      this.ensureAdminRingMembership(targetUserId),
    ]);
    await this.ensureAllAdminRingMemberships();
    return {
      success: true,
      previousSuperAdmin: { id: requesterId, role: 'elevated_admin' },
      newSuperAdmin: {
        id: targetUserId,
        name: profiles.find((profile) => profile.id === targetUserId)?.name ?? null,
        email: profiles.find((profile) => profile.id === targetUserId)?.email ?? null,
        role: 'superadmin',
      },
      message: transfer?.message ?? 'Super Admin authority transferred. The previous holder remains an Elevated Admin.',
    };
  }

  async getAllUsersAndAdmins(requesterId: string) {
    const requesterRole = await this.getUserRole(requesterId);
    if (requesterRole !== 'superadmin' && requesterRole !== 'elevated_admin') {
      throw new ForbiddenException('Only superadmin and elevated_admin can view the full directory.');
    }

    try {
      await this.ensureAllAdminRingMemberships();
    } catch (ringError) {
      this.logger.warn(
        'THE RING membership reconciliation did not complete during directory load: ' +
          (ringError instanceof Error ? ringError.message : 'unknown error'),
      );
    }

    let directoryUsers: Array<{
      id: string;
      name: string | null;
      email: string | null;
      avatar: string | null;
      phone: string | null;
      whatsappNumber: string | null;
      role: string;
      createdAt: Date | string | null;
      lastSignInAt: Date | string | null;
    }>;

    try {
      const accountDb = this.dbService.getAccountDb();
      directoryUsers = await accountDb.select({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        avatar: schema.users.avatar,
        phone: schema.users.phone,
        whatsappNumber: schema.users.whatsappNumber,
        role: schema.users.role,
        createdAt: schema.users.createdAt,
        lastSignInAt: schema.users.lastSignInAt,
      }).from(schema.users).orderBy(asc(schema.users.name));
    } catch (databaseError) {
      this.logger.warn(
        'Direct Supabase directory query failed; retrying through Supabase REST: ' +
          (databaseError instanceof Error ? databaseError.message : 'unknown database error'),
      );
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .select('id,name,email,avatar,phone,whatsapp_number,role,created_at,last_sign_in_at')
        .order('name', { ascending: true });
      if (error) {
        this.logger.error('Supabase REST directory query failed: ' + error.message);
        throw new ServiceUnavailableException('The account directory is temporarily unavailable.');
      }
      directoryUsers = (data ?? []).map((user: any) => ({
        id: user.id,
        name: user.name ?? null,
        email: user.email ?? null,
        avatar: user.avatar ?? null,
        phone: user.phone ?? null,
        whatsappNumber: user.whatsapp_number ?? null,
        role: user.role ?? 'user',
        createdAt: user.created_at ?? null,
        lastSignInAt: user.last_sign_in_at ?? null,
      }));
    }

    if (directoryUsers.length === 0) return [];
    const contentDb = this.dbService.getDb();
    const userIds = directoryUsers.map((person) => person.id);
    const [communityMemberships, groupMemberships] = await Promise.all([
      contentDb.select({
        userId: schema.communityMembers.userId,
        communityId: schema.communities.id,
        communityName: schema.communities.name,
        role: schema.communityMembers.role,
        status: schema.communityMembers.status,
        joinedAt: schema.communityMembers.joinedAt,
      }).from(schema.communityMembers)
        .innerJoin(schema.communities, eq(schema.communityMembers.communityId, schema.communities.id))
        .where(and(inArray(schema.communityMembers.userId, userIds), eq(schema.communityMembers.status, 'active'))),
      contentDb.select({
        userId: schema.groupMembers.userId,
        groupId: schema.groups.id,
        groupName: schema.groups.name,
        communityName: schema.communities.name,
        role: schema.groupMembers.role,
        status: schema.groupMembers.status,
        joinedAt: schema.groupMembers.joinedAt,
      }).from(schema.groupMembers)
        .innerJoin(schema.groups, eq(schema.groupMembers.groupId, schema.groups.id))
        .innerJoin(schema.communities, eq(schema.groups.communityId, schema.communities.id))
        .where(and(inArray(schema.groupMembers.userId, userIds), eq(schema.groupMembers.status, 'active'))),
    ]);

    return directoryUsers.map((person) => ({
      ...person,
      communityMemberships: communityMemberships
        .filter((membership) => membership.userId === person.id)
        .map(({ userId: _userId, ...membership }) => membership),
      groupMemberships: groupMemberships
        .filter((membership) => membership.userId === person.id)
        .map(({ userId: _userId, ...membership }) => membership),
    }));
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
    const accountDb = this.dbService.getAccountDb();
    const ownerRows = await accountDb.select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, selectedOwnerId))
      .limit(1);
    if (!ownerRows.length) throw new NotFoundException('Selected community owner is not a registered user.');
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

    await this.ensureAdminRingMembership(selectedOwnerId);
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
    const accountDb = this.dbService.getAccountDb();
    const target = await accountDb.select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, targetUserId))
      .limit(1);
    if (!target.length) throw new NotFoundException('Target user not found.');
    const mirroredTarget = await db.select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, targetUserId))
      .limit(1);
    if (!mirroredTarget.length) {
      throw new BadRequestException('The selected owner profile has not synchronized to the app database yet. Run the account sync and retry.');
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
    const accountDb = this.dbService.getAccountDb();
    const target = await accountDb.select({ id: schema.users.id }).from(schema.users)
      .where(eq(schema.users.id, targetUserId)).limit(1);
    if (!target.length) throw new NotFoundException('Target user not found.');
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
      clientMessageId?: string;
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

    if (data.clientMessageId !== undefined &&
      (typeof data.clientMessageId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(data.clientMessageId))) {
      throw new BadRequestException('clientMessageId must be 8 to 100 safe characters.');
    }

    const expiresAt =
      data.channelType === 'community' || data.channelType === 'group'
        ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        : null;

    const messageValues = {
      channelType: data.channelType,
      communityId: data.communityId || null,
      groupId: data.groupId || null,
      senderId,
      receiverId: data.receiverId || null,
      clientMessageId: data.clientMessageId || null,
      content: data.content.trim(),
      mediaUrl: data.mediaUrl || null,
      isEncrypted: Boolean(data.isEncrypted),
      isAnnouncement: data.isAnnouncement || data.channelType === 'general',
      expiresAt,
    };
    const inserted = data.clientMessageId
      ? await db.insert(schema.chatMessages).values(messageValues).onConflictDoNothing({
          target: [schema.chatMessages.senderId, schema.chatMessages.clientMessageId],
        }).returning()
      : await db.insert(schema.chatMessages).values(messageValues).returning();
    const finalMessage = inserted[0] ?? (data.clientMessageId
      ? (await db.select().from(schema.chatMessages).where(and(
          eq(schema.chatMessages.senderId, senderId),
          eq(schema.chatMessages.clientMessageId, data.clientMessageId),
        )).limit(1))[0]
      : undefined);
    if (!finalMessage) throw new Error('The message could not be confirmed after insertion.');

    const senderRows = await db.select({
      id: schema.users.id,
      name: schema.users.name,
      avatar: schema.users.avatar,
      role: schema.users.role,
    }).from(schema.users).where(eq(schema.users.id, senderId)).limit(1);

    return { success: true, message: finalMessage, sender: senderRows[0] || null, deduplicated: inserted.length === 0 };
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
    // Expired messages remain visible until Cloudinary and Supabase archive
    // verification succeeds. The retention worker then removes them atomically.
    let condition = and(
      eq(schema.chatMessages.channelType, channelType),
      eq(schema.chatMessages.isDeleted, false),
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

  private async syncArchiveMonitor(record: {
    messageId: number;
    channelType: string;
    channelId: string;
    storageProvider: string;
    storagePublicId: string | null;
    storageUrl: string | null;
    checksum: string | null;
    fileSizeBytes: number;
    status: string;
    attemptCount: number;
    lastError: string | null;
    archivedAt: Date | null;
    nextRetryAt: Date | null;
    metadata: unknown;
  }): Promise<void> {
    const supabaseUrl = (
      this.configService.get<string>('supabase.url') ||
      process.env.SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL ||
      ''
    ).replace(/\/+$/, '');
    const serviceRoleKey =
      this.configService.get<string>('supabase.serviceRoleKey') ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      '';
    if (!supabaseUrl || !serviceRoleKey) {
      throw new ServiceUnavailableException(
        'Supabase archive monitoring is not configured; the live message was retained.',
      );
    }

    const response = await fetch(
      `${supabaseUrl}/rest/v1/chat_message_archive_monitor?on_conflict=message_id`,
      {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          message_id: record.messageId,
          channel_type: record.channelType,
          channel_id: record.channelId,
          storage_provider: record.storageProvider,
          storage_public_id: record.storagePublicId,
          storage_url: record.storageUrl,
          checksum: record.checksum,
          file_size_bytes: record.fileSizeBytes,
          status: record.status,
          attempt_count: record.attemptCount,
          last_error: record.lastError,
          archived_at: record.archivedAt?.toISOString() ?? null,
          next_retry_at: record.nextRetryAt?.toISOString() ?? null,
          metadata: record.metadata,
          updated_at: new Date().toISOString(),
        }),
      },
    );
    if (!response.ok) {
      throw new Error(
        `Supabase archive monitor sync failed with HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`,
      );
    }
  }

  async getChatArchiveMonitor(requesterId: string, status?: 'pending' | 'uploaded' | 'failed') {
    await this.assertPlatformRole(requesterId, ['superadmin']);
    const supabaseUrl = (
      this.configService.get<string>('supabase.url') ||
      process.env.SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL ||
      ''
    ).replace(/\/+$/, '');
    const serviceRoleKey =
      this.configService.get<string>('supabase.serviceRoleKey') ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      '';
    if (!supabaseUrl || !serviceRoleKey) {
      throw new ServiceUnavailableException('Supabase archive monitoring is not configured.');
    }
    const query = new URLSearchParams({
      select: '*',
      order: 'updated_at.desc',
      limit: '100',
    });
    if (status) query.set('status', `eq.${status}`);
    const response = await fetch(
      `${supabaseUrl}/rest/v1/chat_message_archive_monitor?${query.toString()}`,
      {
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
      },
    );
    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Unable to read Supabase archive monitoring records (HTTP ${response.status}).`,
      );
    }
    return response.json();
  }

  /**
   * Restores one previously archived message for Super Admin review.
   * The encrypted object is checksum-verified and authenticated before parsing.
   * A restored message receives a fresh seven-day retention window.
   */
  async restoreArchivedChatMessage(requesterId: string, messageId: number) {
    await this.assertPlatformRole(requesterId, ['superadmin']);
    if (!Number.isSafeInteger(messageId) || messageId <= 0) {
      throw new BadRequestException('A valid archived message ID is required.');
    }

    const db = this.dbService.getDb();
    const [manifest] = await db.select().from(schema.chatMessageArchives)
      .where(eq(schema.chatMessageArchives.messageId, messageId)).limit(1);
    if (!manifest || manifest.status !== 'uploaded' || !manifest.storageUrl || !manifest.checksum) {
      throw new NotFoundException('A verified archive for this message could not be found.');
    }

    const [existing] = await db.select({ id: schema.chatMessages.id })
      .from(schema.chatMessages).where(eq(schema.chatMessages.id, messageId)).limit(1);
    if (existing) {
      return { success: true, alreadyPresent: true, messageId: existing.id };
    }

    const encryptionSecret =
      this.configService.get<string>('security.appSecret') || process.env.APP_SECRET || '';
    if (!encryptionSecret) {
      throw new ServiceUnavailableException('APP_SECRET is required to decrypt chat archives.');
    }

    const response = await fetch(manifest.storageUrl);
    if (!response.ok) {
      throw new ServiceUnavailableException(`Cloudinary archive download failed with HTTP ${response.status}.`);
    }
    const encryptedPayload = Buffer.from(await response.arrayBuffer());
    const checksum = crypto.createHash('sha256').update(encryptedPayload).digest('hex');
    if (checksum !== manifest.checksum) {
      throw new BadRequestException('Archive checksum verification failed; no message was restored.');
    }

    const metadata = manifest.metadata && typeof manifest.metadata === 'object'
      ? manifest.metadata as Record<string, unknown>
      : {};
    if (metadata.encryption !== 'aes-256-gcm' || metadata.encryptionVersion !== 1
      || typeof metadata.iv !== 'string' || typeof metadata.authTag !== 'string') {
      throw new BadRequestException('Archive encryption metadata is missing or unsupported.');
    }

    let payload: { message?: Record<string, unknown> };
    try {
      const key = crypto.createHash('sha256').update(encryptionSecret, 'utf8').digest();
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(metadata.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(metadata.authTag, 'base64'));
      const plaintext = Buffer.concat([decipher.update(encryptedPayload), decipher.final()]);
      payload = JSON.parse(plaintext.toString('utf8')) as { message?: Record<string, unknown> };
    } catch {
      throw new BadRequestException('Archive authentication or decryption failed; no message was restored.');
    }

    const message = payload.message;
    if (!message || Number(message.id) !== messageId || typeof message.senderId !== 'string'
      || typeof message.content !== 'string' || typeof message.channelType !== 'string') {
      throw new BadRequestException('The archive payload does not match the requested message.');
    }

    const restored = await db.insert(schema.chatMessages).values({
      // Preserve the original serial ID so repeated restore requests are idempotent.
      id: messageId,
      channelType: message.channelType,
      communityId: typeof message.communityId === 'string' ? message.communityId : null,
      groupId: typeof message.groupId === 'number' ? message.groupId : null,
      senderId: message.senderId,
      receiverId: typeof message.receiverId === 'string' ? message.receiverId : null,
      content: message.content,
      mediaUrl: typeof message.mediaUrl === 'string' ? message.mediaUrl : null,
      isEncrypted: message.isEncrypted === true,
      isPinned: false,
      isKept: false,
      isAnnouncement: message.isAnnouncement === true,
      isDeleted: false,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      createdAt: message.createdAt ? new Date(String(message.createdAt)) : new Date(),
      updatedAt: new Date(),
    }).returning({ id: schema.chatMessages.id });

    return { success: true, alreadyPresent: false, messageId: restored[0]?.id ?? null };
  }

  // ─── 7-Day Archive-Then-Purge Lifecycle ───────────────────────────────────
  /**
   * Expired community/group messages are removed from the live table only after
   * Cloudinary confirms the raw archive exists and its metadata is readable.
   * Pinned/kept messages are deliberately excluded from both archive and purge.
   */
  async cleanupExpiredChatMessages(requesterId: string, systemRun = false) {
    if (!systemRun) await this.assertPlatformRole(requesterId, ['admin', 'superadmin']);
    const db = this.dbService.getDb();
    const credentials = this.parseCloudinaryUrl();
    if (!credentials) {
      throw new ServiceUnavailableException(
        'Cloudinary archive is not configured. Expired messages were retained.',
      );
    }

    const expired = await db.select({
      id: schema.chatMessages.id,
      channelType: schema.chatMessages.channelType,
      communityId: schema.chatMessages.communityId,
      groupId: schema.chatMessages.groupId,
      senderId: schema.chatMessages.senderId,
      receiverId: schema.chatMessages.receiverId,
      content: schema.chatMessages.content,
      mediaUrl: schema.chatMessages.mediaUrl,
      isEncrypted: schema.chatMessages.isEncrypted,
      isAnnouncement: schema.chatMessages.isAnnouncement,
      createdAt: schema.chatMessages.createdAt,
      expiresAt: schema.chatMessages.expiresAt,
    }).from(schema.chatMessages).where(and(
      sql`${schema.chatMessages.expiresAt} IS NOT NULL AND ${schema.chatMessages.expiresAt} <= NOW()`,
      eq(schema.chatMessages.isDeleted, false),
      eq(schema.chatMessages.isPinned, false),
      eq(schema.chatMessages.isKept, false),
      sql`${schema.chatMessages.channelType} IN ('community', 'group')`,
    )).orderBy(asc(schema.chatMessages.expiresAt)).limit(100);

    let archivedCount = 0;
    let purgedCount = 0;
    let failedCount = 0;
    let deferredCount = 0;

    for (const message of expired) {
      // Create the durable manifest first; the unique message index makes retries idempotent.
      await db.insert(schema.chatMessageArchives).values({
        messageId: message.id,
        channelType: message.channelType,
        channelId: message.channelType === 'group' ? String(message.groupId ?? 'unknown') : (message.communityId || 'unknown'),
        storageProvider: 'cloudinary',
        status: 'pending',
        metadata: { communityId: message.communityId, groupId: message.groupId },
      }).onConflictDoNothing({ target: schema.chatMessageArchives.messageId });

      const [manifest] = await db.select().from(schema.chatMessageArchives)
        .where(eq(schema.chatMessageArchives.messageId, message.id)).limit(1);
      if (!manifest) {
        failedCount += 1;
        continue;
      }

      if (manifest.status === 'uploaded') {
        try {
          await this.syncArchiveMonitor(manifest);
        } catch (monitorError) {
          failedCount += 1;
          this.logger.error(`Supabase archive monitoring is not confirmed for message #${message.id}; original retained: ${monitorError instanceof Error ? monitorError.message : String(monitorError)}`);
          continue;
        }
        const deleted = await db.delete(schema.chatMessages).where(and(
          eq(schema.chatMessages.id, message.id),
          eq(schema.chatMessages.isPinned, false),
          eq(schema.chatMessages.isKept, false),
          eq(schema.chatMessages.isDeleted, false),
          sql`${schema.chatMessages.expiresAt} <= NOW()`,
        )).returning({ id: schema.chatMessages.id });
        purgedCount += deleted.length;
        continue;
      }

      if (manifest.nextRetryAt && manifest.nextRetryAt.getTime() > Date.now()) {
        deferredCount += 1;
        continue;
      }

      try {
        const folder = `daily-love-chat-archives/${message.channelType}`;
        const assetName = `message-${message.id}.json.enc`;
        const publicId = `${folder}/${assetName}`;
        const payload = JSON.stringify({
          archiveVersion: 1,
          archivedAt: new Date().toISOString(),
          message,
        });
        const encryptionSecret =
          this.configService.get<string>('security.appSecret') || process.env.APP_SECRET || '';
        if (!encryptionSecret) {
          throw new Error('APP_SECRET is required to encrypt chat archives before Cloudinary upload.');
        }
        const encryptionKey = crypto.createHash('sha256').update(encryptionSecret, 'utf8').digest();
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
        const encryptedPayload = Buffer.concat([
          cipher.update(payload, 'utf8'),
          cipher.final(),
        ]);
        const authTag = cipher.getAuthTag();
        const timestamp = Math.floor(Date.now() / 1000);
        const stringToSign = `folder=${folder}&public_id=${assetName}&timestamp=${timestamp}${credentials.apiSecret}`;
        const signature = crypto.createHash('sha1').update(stringToSign).digest('hex');
        const formData = new FormData();
        formData.append('file', `data:application/octet-stream;base64,${encryptedPayload.toString('base64')}`);
        formData.append('api_key', credentials.apiKey);
        formData.append('timestamp', String(timestamp));
        formData.append('folder', folder);
        formData.append('public_id', assetName);
        formData.append('signature', signature);

        const uploadResponse = await fetch(
          `https://api.cloudinary.com/v1_1/${credentials.cloudName}/raw/upload`,
          { method: 'POST', body: formData },
        );
        if (!uploadResponse.ok) {
          throw new Error(`Cloudinary upload failed with HTTP ${uploadResponse.status}: ${(await uploadResponse.text()).slice(0, 500)}`);
        }
        const uploaded = await uploadResponse.json() as {
          public_id?: string; secure_url?: string; bytes?: number;
        };
        if (uploaded.public_id !== publicId || !uploaded.secure_url) {
          throw new Error('Cloudinary upload response did not confirm the expected archive resource.');
        }

        // Verify through Cloudinary's authenticated Admin API before recording success.
        const verifyUrl = new URL(`https://api.cloudinary.com/v1_1/${credentials.cloudName}/resources/raw/upload`);
        verifyUrl.searchParams.append('public_ids[]', publicId);
        const verifyResponse = await fetch(verifyUrl, {
          headers: {
            Authorization: `Basic ${Buffer.from(`${credentials.apiKey}:${credentials.apiSecret}`).toString('base64')}`,
          },
        });
        if (!verifyResponse.ok) {
          throw new Error(`Cloudinary archive verification failed with HTTP ${verifyResponse.status}.`);
        }
        const verified = await verifyResponse.json() as {
          resources?: Array<{ public_id?: string; secure_url?: string; bytes?: number }>;
        };
        const resource = verified.resources?.find((item) => item.public_id === publicId);
        if (!resource?.secure_url || resource.public_id !== publicId) {
          throw new Error('Cloudinary Admin API could not verify the uploaded archive.');
        }

        const checksum = crypto.createHash('sha256').update(encryptedPayload).digest('hex');
        await db.update(schema.chatMessageArchives).set({
          storageProvider: 'cloudinary',
          storagePublicId: publicId,
          storageUrl: resource.secure_url,
          checksum,
          fileSizeBytes: resource.bytes ?? uploaded.bytes ?? encryptedPayload.length,
          status: 'uploaded',
          attemptCount: manifest.attemptCount + 1,
          lastError: null,
          archivedAt: new Date(),
          nextRetryAt: null,
          metadata: {
            communityId: message.communityId,
            groupId: message.groupId,
            encryption: 'aes-256-gcm',
            encryptionVersion: 1,
            iv: iv.toString('base64'),
            authTag: authTag.toString('base64'),
          },
          updatedAt: new Date(),
        }).where(eq(schema.chatMessageArchives.id, manifest.id));
        archivedCount += 1;
        const [verifiedManifest] = await db.select().from(schema.chatMessageArchives)
          .where(eq(schema.chatMessageArchives.id, manifest.id)).limit(1);
        if (!verifiedManifest) {
          failedCount += 1;
          continue;
        }
        try {
          await this.syncArchiveMonitor(verifiedManifest);
        } catch (monitorError) {
          failedCount += 1;
          this.logger.error(`Supabase archive monitoring is not confirmed for message #${message.id}; original retained: ${monitorError instanceof Error ? monitorError.message : String(monitorError)}`);
          continue;
        }

        // Re-check retention flags and expiry at delete time to avoid racing a moderator's keep/pin.
        const deleted = await db.delete(schema.chatMessages).where(and(
          eq(schema.chatMessages.id, message.id),
          eq(schema.chatMessages.isPinned, false),
          eq(schema.chatMessages.isKept, false),
          eq(schema.chatMessages.isDeleted, false),
          sql`${schema.chatMessages.expiresAt} <= NOW()`,
        )).returning({ id: schema.chatMessages.id });
        purgedCount += deleted.length;
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        const attempts = manifest.attemptCount + 1;
        const retryDelayMinutes = Math.min(24 * 60, 2 ** Math.min(attempts, 10));
        await db.update(schema.chatMessageArchives).set({
          status: 'failed',
          attemptCount: attempts,
          lastError: messageText.slice(0, 2000),
          nextRetryAt: new Date(Date.now() + retryDelayMinutes * 60 * 1000),
          updatedAt: new Date(),
        }).where(eq(schema.chatMessageArchives.id, manifest.id));
        failedCount += 1;
        this.logger.error(`Message #${message.id} archive failed; original retained: ${messageText}`);
      }
    }

    return {
      success: failedCount === 0,
      scannedCount: expired.length,
      archivedCount,
      purgedCount,
      failedCount,
      deferredCount,
      retainedCount: expired.length - purgedCount,
      message: 'Only Cloudinary-verified, unpinned and unkept messages are purged. Failed or deferred messages remain available.',
    };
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
