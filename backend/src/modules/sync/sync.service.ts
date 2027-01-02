import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../database/database.service';
import * as schema from '@db/schema';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';

export interface SyncResult {
  tableName: string;
  direction: string;
  rowsSynced: number;
  durationMs: number;
  errors: string[];
}

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);
  private running = false;

  constructor(private readonly dbService: DatabaseService) {}

  async syncMobileActivityEvents(userId: string, rawEvents: unknown) {
    const eventSchema = z.object({
      clientEventId: z.string().trim().min(8).max(100),
      eventType: z.string().trim().min(2).max(80).regex(/^[a-zA-Z0-9_.:-]+$/),
      payload: z.record(z.string(), z.unknown()).default({}),
      occurredAt: z.string().datetime(),
      deviceId: z.string().trim().min(1).max(100).optional(),
      appVersion: z.string().trim().min(1).max(40).optional(),
    });
    const parsed = z.array(eventSchema).min(1).max(100).safeParse(rawEvents);
    if (!parsed.success) {
      throw new BadRequestException('Mobile activity payload is invalid or exceeds the 100-event batch limit.');
    }
    for (const event of parsed.data) {
      if (JSON.stringify(event.payload).length > 64 * 1024) {
        throw new BadRequestException('A mobile activity payload exceeds the 64 KB limit.');
      }
    }

    for (const event of parsed.data) {
      if (event.eventType === 'notification.mark_read') {
        const notificationId = event.payload.notificationId;
        if (!Number.isSafeInteger(notificationId) || Number(notificationId) <= 0) {
          throw new BadRequestException('notification.mark_read requires a positive notificationId.');
        }
      }
    }

    const db = this.dbService.getContentDb();
    const rows = parsed.data.map((event) => ({
      userId,
      clientEventId: event.clientEventId,
      eventType: event.eventType,
      payload: event.payload,
      occurredAt: new Date(event.occurredAt),
      deviceId: event.deviceId ?? null,
      appVersion: event.appVersion ?? null,
    }));
    const inserted = await db.insert(schema.mobileActivityEvents).values(rows)
      .onConflictDoNothing({
        target: [schema.mobileActivityEvents.userId, schema.mobileActivityEvents.clientEventId],
      })
      .returning({ id: schema.mobileActivityEvents.id });

    // Only explicitly allowlisted idempotent commands are replayed from the offline outbox.
    for (const event of parsed.data) {
      if (event.eventType === 'notification.mark_read') {
        const notificationId = event.payload.notificationId as number;
        await db.update(schema.notifications)
          .set({ isRead: true })
          .where(and(
            eq(schema.notifications.userId, userId),
            eq(schema.notifications.id, Number(notificationId)),
          ));
      } else if (event.eventType === 'notification.mark_all_read') {
        const requestedCutoff = event.payload.createdBefore;
        const parsedCutoff = typeof requestedCutoff === 'string' ? Date.parse(requestedCutoff) : Number.NaN;
        // Older queued clients may not include createdBefore; occurredAt is their action time.
        const createdBefore = new Date(Number.isFinite(parsedCutoff) ? parsedCutoff : Date.parse(event.occurredAt));
        await db.update(schema.notifications)
          .set({ isRead: true })
          .where(and(
            eq(schema.notifications.userId, userId),
            eq(schema.notifications.isRead, false),
            lte(schema.notifications.createdAt, createdBefore),
          ));
      }
    }

    return {
      insertedCount: inserted.length,
      acceptedCount: rows.length,
      acknowledgedEventIds: rows.map((row) => row.clientEventId),
    };
  }

  async syncReadingLogs(userId: string, rawLogs: unknown, profile?: { email?: string | null; name?: string | null; avatar?: string | null; createdAt?: Date | string; lastSignInAt?: Date | string }) {
    const logSchema = z.object({
      contentId: z.string().trim().min(1).max(100),
      contentType: z.enum(['bible_chapter', 'devotional', 'hymn', 'reading_assignment']),
      bookNumber: z.number().int().positive().optional(),
      chapter: z.number().int().positive().optional(),
      translationCode: z.string().trim().min(1).max(20).optional(),
      translation: z.string().trim().min(1).max(20).optional(),
      startVerse: z.number().int().positive().optional(),
      endVerse: z.number().int().positive().optional(),
      timeSpent: z.number().int().min(0).max(86400),
      versesRead: z.number().int().min(0).max(1000).optional(),
      scrollDepth: z.number().int().min(0).max(100),
      completedAt: z.string().datetime(),
      clientLogId: z.string().trim().min(8).max(100),
      sessionId: z.string().uuid().optional(),
      groupId: z.number().int().positive().optional(),
    }).refine(
      (log) => log.startVerse === undefined || log.endVerse === undefined || log.endVerse >= log.startVerse,
      { message: 'The ending verse must not be before the starting verse.' },
    );
    const parsed = z.array(logSchema).min(1).max(100).safeParse(rawLogs);
    if (!parsed.success) {
      throw new BadRequestException('Reading activity payload is invalid or exceeds the 100-record batch limit.');
    }

    const db = this.dbService.getContentDb();
    const groupIds = [...new Set(parsed.data.map((log) => log.groupId).filter((id): id is number => id !== undefined))];
    if (groupIds.length) {
      const memberships = await db.select({ groupId: schema.groupMembers.groupId })
        .from(schema.groupMembers)
        .where(and(
          eq(schema.groupMembers.userId, userId),
          eq(schema.groupMembers.status, 'active'),
          inArray(schema.groupMembers.groupId, groupIds),
        ));
      const allowed = new Set(memberships.map((row: { groupId: number }) => row.groupId));
      if (groupIds.some((id) => !allowed.has(id))) {
        throw new BadRequestException('A reading record references a group the account does not belong to.');
      }
    }

    const now = Date.now();
    const rows = parsed.data.map((log) => {
      const parsedDate = new Date(log.completedAt);
      if (!Number.isFinite(parsedDate.getTime()) || parsedDate.getTime() > now + 5 * 60_000) {
        throw new BadRequestException('A reading record contains an invalid timestamp.');
      }
      return {
        userId,
        sessionId: log.sessionId ?? randomUUID(),
        groupId: log.groupId ?? null,
        contentId: log.contentId,
        contentType: log.contentType,
        bookNumber: log.bookNumber ?? null,
        chapter: log.chapter ?? null,
        translationCode: log.translationCode ?? log.translation ?? null,
        translation: log.translation ?? log.translationCode ?? null,
        startVerse: log.startVerse ?? null,
        endVerse: log.endVerse ?? null,
        timeSpent: log.timeSpent,
        versesRead: log.versesRead ?? 0,
        scrollDepth: log.scrollDepth,
        completedAt: parsedDate.getTime() > now ? new Date(now) : parsedDate,
        clientLogId: log.clientLogId,
      };
    });

    const profileNow = new Date();
    const profileDate = (value?: Date | string) => value instanceof Date
      ? value
      : value ? new Date(value) : profileNow;
    await db.insert(schema.users).values({
      id: userId,
      email: profile?.email ?? null,
      name: profile?.name ?? 'Believer',
      avatar: profile?.avatar ?? null,
      role: 'user',
      createdAt: profileDate(profile?.createdAt),
      updatedAt: profileNow,
      lastSignInAt: profileDate(profile?.lastSignInAt),
    }).onConflictDoNothing({ target: schema.users.id });

    const inserted: Array<{ id: number }> = await this.dbService.withReadingLogsDb(userId, (readingDb: any) =>
      readingDb.insert(schema.readingLogs).values(rows)
        .onConflictDoNothing({ target: schema.readingLogs.clientLogId })
        .returning({ id: schema.readingLogs.id }),
    );
    return { syncedCount: inserted.length, acceptedCount: rows.length };
  }

  async checkHealth() {
    return this.dbService.checkHealth();
  }

  /**
   * Explicit ownership boundaries:
   * - Supabase -> Neon: user identity/profile replica (same Supabase UUID).
   * - Neon -> Supabase: Bible, hymns, and published devotionals for resilient public reading.
   * Password hashes, tokens, community data, and archive data are never copied.
   */
  async runSync(): Promise<SyncResult[]> {
    if (this.running) {
      return [{ tableName: 'sync', direction: 'scheduled', rowsSynced: 0, durationMs: 0, errors: ['A synchronization run is already in progress.'] }];
    }
    this.running = true;
    try {
      const users = await this.syncUsersToNeon();
      const content = await this.syncPublicContentToSupabase();
      return [users, ...content];
    } finally {
      this.running = false;
    }
  }

  private async syncUsersToNeon(): Promise<SyncResult> {
    const started = Date.now();
    let rowsSynced = 0;
    const errors: string[] = [];
    const source = this.dbService.getSupabaseDb();
    const target = this.dbService.getNeonDb();
    if (!source || !target) {
      return { tableName: 'users', direction: 'supabase→neon', rowsSynced, durationMs: Date.now() - started, errors: ['Both account databases must be configured.'] };
    }
    try {
      const pageSize = 500;
      let offset = 0;
      while (true) {
        const rows = await source.select({
          id: schema.users.id, email: schema.users.email, name: schema.users.name,
          avatar: schema.users.avatar, phone: schema.users.phone,
          whatsappNumber: schema.users.whatsappNumber, role: schema.users.role,
          createdAt: schema.users.createdAt, updatedAt: schema.users.updatedAt,
          lastSignInAt: schema.users.lastSignInAt,
        }).from(schema.users).orderBy(asc(schema.users.id)).limit(pageSize).offset(offset);
        if (!rows.length) break;
        await target.insert(schema.users).values(rows).onConflictDoUpdate({
          target: schema.users.id,
          set: {
            email: sql`excluded.email`, name: sql`excluded.name`, avatar: sql`excluded.avatar`,
            phone: sql`excluded.phone`, whatsappNumber: sql`excluded.whatsapp_number`, role: sql`excluded.role`,
            updatedAt: sql`excluded.updated_at`, lastSignInAt: sql`excluded.last_sign_in_at`,
          },
        });
        rowsSynced += rows.length;
        if (rows.length < pageSize) break;
        offset += rows.length;
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Unknown user synchronization error');
      this.logger.error('Supabase-to-Neon user replication failed', error instanceof Error ? error.stack : undefined);
    }
    return { tableName: 'users', direction: 'supabase→neon', rowsSynced, durationMs: Date.now() - started, errors };
  }

  private async syncPublicContentToSupabase(): Promise<SyncResult[]> {
    const source = this.dbService.getNeonDb();
    const target = this.dbService.getSupabaseDb();
    if (!source || !target) {
      return ['bible_books', 'bible_verses', 'hymns', 'devotionals'].map((tableName) => ({
        tableName, direction: 'neon→supabase', rowsSynced: 0, durationMs: 0,
        errors: ['Both content databases must be configured.'],
      }));
    }

    const results: SyncResult[] = [];
    const replicate = async (tableName: string, loadPage: (offset: number, limit: number) => Promise<any[]>, write: (batch: any[]) => Promise<void>) => {
      const started = Date.now();
      let rowsSynced = 0;
      const errors: string[] = [];
      try {
        const pageSize = 500;
        let offset = 0;
        while (true) {
          const batch = await loadPage(offset, pageSize);
          if (!batch.length) break;
          await write(batch);
          rowsSynced += batch.length;
          if (batch.length < pageSize) break;
          offset += batch.length;
        }
        const sequenceName = ({ bible_books: 'bible_books', bible_verses: 'bible_verses', hymns: 'hymns', devotionals: 'devotionals' } as Record<string, string>)[tableName];
        if (sequenceName) {
          await target.execute(sql.raw("SELECT setval(pg_get_serial_sequence('public." + sequenceName + "', 'id'), GREATEST(COALESCE((SELECT MAX(id) FROM public." + sequenceName + "), 1), 1), true)"));
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Unknown replication error');
        this.logger.error(`Neon-to-Supabase ${tableName} replication failed`, error instanceof Error ? error.stack : undefined);
      }
      results.push({ tableName, direction: 'neon→supabase', rowsSynced, durationMs: Date.now() - started, errors });
    };

    await replicate('bible_books',
      (offset, limit) => source.select().from(schema.bibleBooks).orderBy(asc(schema.bibleBooks.id)).limit(limit).offset(offset),
      (batch) => target.insert(schema.bibleBooks).values(batch).onConflictDoUpdate({
        target: schema.bibleBooks.id,
        set: {
          bookNumber: sql`excluded.book_number`, name: sql`excluded.name`,
          shortName: sql`excluded.short_name`, testament: sql`excluded.testament`,
          genre: sql`excluded.genre`, chapters: sql`excluded.chapters`, order: sql`excluded."order"`,
        },
      }));
    await replicate('bible_verses',
      (offset, limit) => source.select().from(schema.bibleVerses).orderBy(asc(schema.bibleVerses.id)).limit(limit).offset(offset),
      (batch) => target.insert(schema.bibleVerses).values(batch).onConflictDoUpdate({
        target: schema.bibleVerses.id,
        set: {
          bookId: sql`excluded.book_id`, bookNumber: sql`excluded.book_number`,
          chapter: sql`excluded.chapter`, verse: sql`excluded.verse`, text: sql`excluded.text`,
        },
      }));
    await replicate('hymns',
      (offset, limit) => source.select().from(schema.hymns).orderBy(asc(schema.hymns.id)).limit(limit).offset(offset),
      (batch) => target.insert(schema.hymns).values(batch).onConflictDoUpdate({
        target: schema.hymns.id,
        set: {
          hymnNumber: sql`excluded.hymn_number`, title: sql`excluded.title`,
          author: sql`excluded.author`, composer: sql`excluded.composer`,
          meter: sql`excluded.meter`, key: sql`excluded.key`,
          stanzas: sql`excluded.stanzas`, chorus: sql`excluded.chorus`,
          category: sql`excluded.category`,
        },
      }));
    await replicate('devotionals',
      (offset, limit) => source.select().from(schema.devotionals).orderBy(asc(schema.devotionals.id)).limit(limit).offset(offset),
      (batch) => target.insert(schema.devotionals).values(batch).onConflictDoUpdate({
        target: schema.devotionals.id,
        set: {
          title: sql`excluded.title`, language: sql`excluded.language`, scripture: sql`excluded.scripture`,
          scriptureText: sql`excluded.scripture_text`, body: sql`excluded.body`,
          reflection: sql`excluded.reflection`, prayer: sql`excluded.prayer`,
          topic: sql`excluded.topic`, declarationOfFaith: sql`excluded.declaration_of_faith`,
          dailyCapsule: sql`excluded.daily_capsule`, brothersKeeper: sql`excluded.brothers_keeper`,
          dailyBibleReading: sql`excluded.daily_bible_reading`, otherInfo: sql`excluded.other_info`,
          author: sql`excluded.author`, mediaUrl: sql`excluded.media_url`, source: sql`excluded.source`,
          devotionalDate: sql`excluded.devotional_date`, isPublished: sql`excluded.is_published`,
          updatedAt: sql`excluded.updated_at`,
        },
      }));
    return results;
  }


}
