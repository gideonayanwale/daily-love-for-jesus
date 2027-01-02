import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../database/database.service';
import * as schema from '@db/schema';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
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
    const target = this.dbService.getNeonDb();
    if (!target) {
      return { tableName: 'users', direction: 'supabase→neon', rowsSynced, durationMs: Date.now() - started, errors: ['Neon content database is unavailable.'] };
    }

    let source: any = null;
    try { source = this.dbService.getSupabaseDb(); } catch { /* service-role REST below */ }
    const accountRest = this.dbService.getAccountRestClient();

    try {
      const pageSize = 500;
      let offset = 0;
      while (true) {
        let rows: any[] = [];
        if (source) {
          try {
            rows = await source.select({
              id: schema.users.id, email: schema.users.email, name: schema.users.name,
              avatar: schema.users.avatar, phone: schema.users.phone,
              whatsappNumber: schema.users.whatsappNumber, role: schema.users.role,
              createdAt: schema.users.createdAt, updatedAt: schema.users.updatedAt,
              lastSignInAt: schema.users.lastSignInAt,
            }).from(schema.users).orderBy(asc(schema.users.id)).limit(pageSize).offset(offset);
          } catch (directError) {
            this.logger.warn(`Direct Supabase user synchronization failed; switching to service-role REST: ${directError instanceof Error ? directError.message : 'unknown error'}`);
            source = null;
          }
        }
        if (!source) {
          const { data, error } = await accountRest.from('users')
            .select('id,email,name,avatar,phone,whatsapp_number,role,created_at,updated_at,last_sign_in_at')
            .order('id', { ascending: true })
            .range(offset, offset + pageSize - 1);
          if (error) throw new Error(`Supabase REST user synchronization failed: ${error.message}`);
          rows = (data ?? []).map((row: any) => ({
            id: row.id,
            email: row.email ?? null,
            name: row.name ?? null,
            avatar: row.avatar ?? null,
            phone: row.phone ?? null,
            whatsappNumber: row.whatsapp_number ?? null,
            role: row.role ?? 'user',
            createdAt: row.created_at ? new Date(row.created_at) : new Date(),
            updatedAt: row.updated_at ? new Date(row.updated_at) : new Date(),
            lastSignInAt: row.last_sign_in_at ? new Date(row.last_sign_in_at) : new Date(),
          }));
        }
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
    let target: any = null;
    try { target = this.dbService.getSupabaseDb(); } catch { /* service-role REST below */ }
    const targetRest = this.dbService.getAccountRestClient();
    if (!source) {
      return ['bible_books', 'bible_verses', 'hymns', 'devotionals'].map((tableName) => ({
        tableName, direction: 'neon→supabase', rowsSynced: 0, durationMs: 0,
        errors: ['Neon content database is unavailable.'],
      }));
    }
    const toSnakeCase = (value: string) => value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    const toSupabaseRow = (row: Record<string, unknown>) => Object.fromEntries(
      Object.entries(row).map(([key, value]) => [toSnakeCase(key), value]),
    );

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
          if (target) {
            try {
              await target.execute(sql.raw("SELECT setval(pg_get_serial_sequence('public." + sequenceName + "', 'id'), GREATEST(COALESCE((SELECT MAX(id) FROM public." + sequenceName + "), 1), 1), true)"));
            } catch (sequenceError) {
              this.logger.warn(`Direct Supabase sequence repair failed for ${tableName}; retrying with service-role RPC: ${sequenceError instanceof Error ? sequenceError.message : 'unknown error'}`);
              const { error } = await targetRest.rpc('sync_public_content_sequence', { p_table_name: sequenceName });
              if (error) throw new Error(`Supabase sequence repair failed for ${tableName}: ${error.message}`);
            }
          } else {
            const { error } = await targetRest.rpc('sync_public_content_sequence', { p_table_name: sequenceName });
            if (error) throw new Error(`Supabase sequence repair failed for ${tableName}: ${error.message}`);
          }
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Unknown replication error');
        this.logger.error(`Neon-to-Supabase ${tableName} replication failed`, error instanceof Error ? error.stack : undefined);
      }
      results.push({ tableName, direction: 'neon→supabase', rowsSynced, durationMs: Date.now() - started, errors });
    };

    await replicate('bible_books',
      (offset, limit) => source.select().from(schema.bibleBooks).orderBy(asc(schema.bibleBooks.id)).limit(limit).offset(offset),
      async (batch) => {
        if (target) {
          try {
            const table = [schema.bibleBooks, schema.bibleVerses, schema.hymns, schema.devotionals][0];
            if (0 === 0) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.bibleBooks.id,
              set: { bookNumber: sql`excluded.book_number`, name: sql`excluded.name`, shortName: sql`excluded.short_name`, testament: sql`excluded.testament`, genre: sql`excluded.genre`, chapters: sql`excluded.chapters`, order: sql`excluded."order"` },
            });
            if (0 === 1) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.bibleVerses.id,
              set: { bookId: sql`excluded.book_id`, bookNumber: sql`excluded.book_number`, chapter: sql`excluded.chapter`, verse: sql`excluded.verse`, text: sql`excluded.text` },
            });
            if (0 === 2) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.hymns.id,
              set: { hymnNumber: sql`excluded.hymn_number`, title: sql`excluded.title`, author: sql`excluded.author`, composer: sql`excluded.composer`, meter: sql`excluded.meter`, key: sql`excluded.key`, stanzas: sql`excluded.stanzas`, chorus: sql`excluded.chorus`, category: sql`excluded.category` },
            });
            return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.devotionals.id,
              set: { title: sql`excluded.title`, language: sql`excluded.language`, scripture: sql`excluded.scripture`, scriptureText: sql`excluded.scripture_text`, body: sql`excluded.body`, reflection: sql`excluded.reflection`, prayer: sql`excluded.prayer`, topic: sql`excluded.topic`, declarationOfFaith: sql`excluded.declaration_of_faith`, dailyCapsule: sql`excluded.daily_capsule`, brothersKeeper: sql`excluded.brothers_keeper`, dailyBibleReading: sql`excluded.daily_bible_reading`, otherInfo: sql`excluded.other_info`, author: sql`excluded.author`, mediaUrl: sql`excluded.media_url`, source: sql`excluded.source`, devotionalDate: sql`excluded.devotional_date`, isPublished: sql`excluded.is_published`, updatedAt: sql`excluded.updated_at` },
            });
          } catch (directError) {
            this.logger.warn(`Direct Supabase content upsert failed for ${['bible_books','bible_verses','hymns','devotionals'][0]}; switching to REST: ${directError instanceof Error ? directError.message : 'unknown error'}`);
          }
        }
        const tableName = ['bible_books','bible_verses','hymns','devotionals'][0];
        const { error } = await targetRest.from(tableName).upsert(batch.map(toSupabaseRow), { onConflict: 'id' });
        if (error) throw new Error(`Supabase REST content upsert failed for ${tableName}: ${error.message}`);
      });
    await replicate('bible_verses',
      (offset, limit) => source.select().from(schema.bibleVerses).orderBy(asc(schema.bibleVerses.id)).limit(limit).offset(offset),
      async (batch) => {
        if (target) {
          try {
            const table = [schema.bibleBooks, schema.bibleVerses, schema.hymns, schema.devotionals][1];
            if (1 === 0) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.bibleBooks.id,
              set: { bookNumber: sql`excluded.book_number`, name: sql`excluded.name`, shortName: sql`excluded.short_name`, testament: sql`excluded.testament`, genre: sql`excluded.genre`, chapters: sql`excluded.chapters`, order: sql`excluded."order"` },
            });
            if (1 === 1) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.bibleVerses.id,
              set: { bookId: sql`excluded.book_id`, bookNumber: sql`excluded.book_number`, chapter: sql`excluded.chapter`, verse: sql`excluded.verse`, text: sql`excluded.text` },
            });
            if (1 === 2) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.hymns.id,
              set: { hymnNumber: sql`excluded.hymn_number`, title: sql`excluded.title`, author: sql`excluded.author`, composer: sql`excluded.composer`, meter: sql`excluded.meter`, key: sql`excluded.key`, stanzas: sql`excluded.stanzas`, chorus: sql`excluded.chorus`, category: sql`excluded.category` },
            });
            return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.devotionals.id,
              set: { title: sql`excluded.title`, language: sql`excluded.language`, scripture: sql`excluded.scripture`, scriptureText: sql`excluded.scripture_text`, body: sql`excluded.body`, reflection: sql`excluded.reflection`, prayer: sql`excluded.prayer`, topic: sql`excluded.topic`, declarationOfFaith: sql`excluded.declaration_of_faith`, dailyCapsule: sql`excluded.daily_capsule`, brothersKeeper: sql`excluded.brothers_keeper`, dailyBibleReading: sql`excluded.daily_bible_reading`, otherInfo: sql`excluded.other_info`, author: sql`excluded.author`, mediaUrl: sql`excluded.media_url`, source: sql`excluded.source`, devotionalDate: sql`excluded.devotional_date`, isPublished: sql`excluded.is_published`, updatedAt: sql`excluded.updated_at` },
            });
          } catch (directError) {
            this.logger.warn(`Direct Supabase content upsert failed for ${['bible_books','bible_verses','hymns','devotionals'][1]}; switching to REST: ${directError instanceof Error ? directError.message : 'unknown error'}`);
          }
        }
        const tableName = ['bible_books','bible_verses','hymns','devotionals'][1];
        const { error } = await targetRest.from(tableName).upsert(batch.map(toSupabaseRow), { onConflict: 'id' });
        if (error) throw new Error(`Supabase REST content upsert failed for ${tableName}: ${error.message}`);
      });
    await replicate('hymns',
      (offset, limit) => source.select().from(schema.hymns).orderBy(asc(schema.hymns.id)).limit(limit).offset(offset),
      async (batch) => {
        if (target) {
          try {
            const table = [schema.bibleBooks, schema.bibleVerses, schema.hymns, schema.devotionals][2];
            if (2 === 0) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.bibleBooks.id,
              set: { bookNumber: sql`excluded.book_number`, name: sql`excluded.name`, shortName: sql`excluded.short_name`, testament: sql`excluded.testament`, genre: sql`excluded.genre`, chapters: sql`excluded.chapters`, order: sql`excluded."order"` },
            });
            if (2 === 1) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.bibleVerses.id,
              set: { bookId: sql`excluded.book_id`, bookNumber: sql`excluded.book_number`, chapter: sql`excluded.chapter`, verse: sql`excluded.verse`, text: sql`excluded.text` },
            });
            if (2 === 2) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.hymns.id,
              set: { hymnNumber: sql`excluded.hymn_number`, title: sql`excluded.title`, author: sql`excluded.author`, composer: sql`excluded.composer`, meter: sql`excluded.meter`, key: sql`excluded.key`, stanzas: sql`excluded.stanzas`, chorus: sql`excluded.chorus`, category: sql`excluded.category` },
            });
            return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.devotionals.id,
              set: { title: sql`excluded.title`, language: sql`excluded.language`, scripture: sql`excluded.scripture`, scriptureText: sql`excluded.scripture_text`, body: sql`excluded.body`, reflection: sql`excluded.reflection`, prayer: sql`excluded.prayer`, topic: sql`excluded.topic`, declarationOfFaith: sql`excluded.declaration_of_faith`, dailyCapsule: sql`excluded.daily_capsule`, brothersKeeper: sql`excluded.brothers_keeper`, dailyBibleReading: sql`excluded.daily_bible_reading`, otherInfo: sql`excluded.other_info`, author: sql`excluded.author`, mediaUrl: sql`excluded.media_url`, source: sql`excluded.source`, devotionalDate: sql`excluded.devotional_date`, isPublished: sql`excluded.is_published`, updatedAt: sql`excluded.updated_at` },
            });
          } catch (directError) {
            this.logger.warn(`Direct Supabase content upsert failed for ${['bible_books','bible_verses','hymns','devotionals'][2]}; switching to REST: ${directError instanceof Error ? directError.message : 'unknown error'}`);
          }
        }
        const tableName = ['bible_books','bible_verses','hymns','devotionals'][2];
        const { error } = await targetRest.from(tableName).upsert(batch.map(toSupabaseRow), { onConflict: 'id' });
        if (error) throw new Error(`Supabase REST content upsert failed for ${tableName}: ${error.message}`);
      });
    await replicate('devotionals',
      (offset, limit) => source.select().from(schema.devotionals).orderBy(asc(schema.devotionals.id)).limit(limit).offset(offset),
      async (batch) => {
        if (target) {
          try {
            const table = [schema.bibleBooks, schema.bibleVerses, schema.hymns, schema.devotionals][3];
            if (3 === 0) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.bibleBooks.id,
              set: { bookNumber: sql`excluded.book_number`, name: sql`excluded.name`, shortName: sql`excluded.short_name`, testament: sql`excluded.testament`, genre: sql`excluded.genre`, chapters: sql`excluded.chapters`, order: sql`excluded."order"` },
            });
            if (3 === 1) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.bibleVerses.id,
              set: { bookId: sql`excluded.book_id`, bookNumber: sql`excluded.book_number`, chapter: sql`excluded.chapter`, verse: sql`excluded.verse`, text: sql`excluded.text` },
            });
            if (3 === 2) return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.hymns.id,
              set: { hymnNumber: sql`excluded.hymn_number`, title: sql`excluded.title`, author: sql`excluded.author`, composer: sql`excluded.composer`, meter: sql`excluded.meter`, key: sql`excluded.key`, stanzas: sql`excluded.stanzas`, chorus: sql`excluded.chorus`, category: sql`excluded.category` },
            });
            return await target.insert(table).values(batch).onConflictDoUpdate({
              target: schema.devotionals.id,
              set: { title: sql`excluded.title`, language: sql`excluded.language`, scripture: sql`excluded.scripture`, scriptureText: sql`excluded.scripture_text`, body: sql`excluded.body`, reflection: sql`excluded.reflection`, prayer: sql`excluded.prayer`, topic: sql`excluded.topic`, declarationOfFaith: sql`excluded.declaration_of_faith`, dailyCapsule: sql`excluded.daily_capsule`, brothersKeeper: sql`excluded.brothers_keeper`, dailyBibleReading: sql`excluded.daily_bible_reading`, otherInfo: sql`excluded.other_info`, author: sql`excluded.author`, mediaUrl: sql`excluded.media_url`, source: sql`excluded.source`, devotionalDate: sql`excluded.devotional_date`, isPublished: sql`excluded.is_published`, updatedAt: sql`excluded.updated_at` },
            });
          } catch (directError) {
            this.logger.warn(`Direct Supabase content upsert failed for ${['bible_books','bible_verses','hymns','devotionals'][3]}; switching to REST: ${directError instanceof Error ? directError.message : 'unknown error'}`);
          }
        }
        const tableName = ['bible_books','bible_verses','hymns','devotionals'][3];
        const { error } = await targetRest.from(tableName).upsert(batch.map(toSupabaseRow), { onConflict: 'id' });
        if (error) throw new Error(`Supabase REST content upsert failed for ${tableName}: ${error.message}`);
      });
    return results;
  }


}
