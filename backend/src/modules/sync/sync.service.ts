import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import * as schema from '@db/schema';
import { eq } from 'drizzle-orm';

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

  async checkHealth() {
    return this.dbService.checkHealth();
  }

  /**
   * Explicit ownership boundaries:
   * - Supabase -> Neon: user identity/profile replica (same Supabase UUID).
   * - Neon -> Supabase: published devotionals for resilient public reading.
   * Password hashes, tokens, community data, and archive data are never copied.
   */
  async runSync(): Promise<SyncResult[]> {
    if (this.running) {
      return [{ tableName: 'sync', direction: 'scheduled', rowsSynced: 0, durationMs: 0, errors: ['A synchronization run is already in progress.'] }];
    }
    this.running = true;
    try {
      const users = await this.syncUsersToNeon();
      const devotionals = await this.syncPublishedDevotionalsToSupabase();
      return [users, devotionals];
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
      const rows = await source.select({
        id: schema.users.id, email: schema.users.email, name: schema.users.name,
        avatar: schema.users.avatar, phone: schema.users.phone,
        whatsappNumber: schema.users.whatsappNumber, role: schema.users.role,
        createdAt: schema.users.createdAt, updatedAt: schema.users.updatedAt,
        lastSignInAt: schema.users.lastSignInAt,
      }).from(schema.users).limit(5000);
      for (const row of rows) {
        await target.insert(schema.users).values(row).onConflictDoUpdate({
          target: schema.users.id,
          set: {
            email: row.email, name: row.name, avatar: row.avatar,
            phone: row.phone, whatsappNumber: row.whatsappNumber,
            updatedAt: row.updatedAt, lastSignInAt: row.lastSignInAt,
          },
        });
        rowsSynced += 1;
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Unknown user synchronization error');
      this.logger.error('Supabase-to-Neon user replication failed', error instanceof Error ? error.stack : undefined);
    }
    return { tableName: 'users', direction: 'supabase→neon', rowsSynced, durationMs: Date.now() - started, errors };
  }

  private async syncPublishedDevotionalsToSupabase(): Promise<SyncResult> {
    const started = Date.now();
    let rowsSynced = 0;
    const errors: string[] = [];
    const source = this.dbService.getNeonDb();
    const target = this.dbService.getSupabaseDb();
    if (!source || !target) {
      return { tableName: 'devotionals', direction: 'neon→supabase', rowsSynced, durationMs: Date.now() - started, errors: ['Both content databases must be configured.'] };
    }
    try {
      const rows = await source.select().from(schema.devotionals)
        .where(eq(schema.devotionals.isPublished, true)).limit(5000);
      for (const row of rows) {
        await target.insert(schema.devotionals).values(row).onConflictDoUpdate({
          target: schema.devotionals.id,
          set: {
            title: row.title, scripture: row.scripture, scriptureText: row.scriptureText,
            body: row.body, reflection: row.reflection, prayer: row.prayer,
            author: row.author, source: row.source, devotionalDate: row.devotionalDate,
            isPublished: row.isPublished, updatedAt: row.updatedAt,
          },
        });
        rowsSynced += 1;
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Unknown devotional synchronization error');
      this.logger.error('Neon-to-Supabase devotional replication failed', error instanceof Error ? error.stack : undefined);
    }
    return { tableName: 'devotionals', direction: 'neon→supabase', rowsSynced, durationMs: Date.now() - started, errors };
  }
}
