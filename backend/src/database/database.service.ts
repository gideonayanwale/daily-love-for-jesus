import { Injectable, OnModuleInit, OnModuleDestroy, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as schema from '@db/schema';
import * as relations from '@db/relations';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { sql } from 'drizzle-orm';
import { createClient } from '@supabase/supabase-js';
import { runNeonMigrations } from './migrations/migration-runner';

const fullSchema = { ...schema, ...relations };

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private neonClient: ReturnType<typeof postgres> | null = null;
  private neonDb: any = null;
  private readingLogsClient: ReturnType<typeof postgres> | null = null;
  private readingLogsDb: any = null;
  private supabaseClient: ReturnType<typeof postgres> | null = null;
  private supabaseDb: any = null;
  private supabaseRestClient: any = null;
  private activeContentDb: any = null;
  private healthTimer: NodeJS.Timeout | null = null;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit() {
    const neonUrl = this.configService.get<string>('database.neonDatabaseUrl');
    const vercelEnvironment = process.env.VERCEL_ENV?.trim().toLowerCase();
    const isProductionRuntime = vercelEnvironment
      ? vercelEnvironment === 'production'
      : this.configService.get<string>('nodeEnv') === 'production';

    if (neonUrl && isProductionRuntime) {
      const result = await runNeonMigrations(neonUrl, {
        onLog: (message) => this.logger.log(message),
      });
      this.logger.log(
        `Neon backend migrations ready. Applied: ${result.applied.length}; already applied: ${result.skipped.length}.`,
      );
    } else if (neonUrl) {
      this.logger.log(
        `Automatic Neon migrations skipped for ${vercelEnvironment || 'non-production'} environment.`,
      );
    }

    this.initNeon();
    this.initSupabase();
    this.activeContentDb = this.neonDb ?? this.supabaseDb;
    void this.checkHealth();
    this.healthTimer = setInterval(() => { void this.checkHealth(); }, 15000);
  }

  onModuleDestroy() {
    if (this.healthTimer) clearInterval(this.healthTimer);
    if (this.neonClient) void this.neonClient.end().catch(() => undefined);
    if (this.readingLogsClient) void this.readingLogsClient.end().catch(() => undefined);
    if (this.supabaseClient) void this.supabaseClient.end().catch(() => undefined);
  }

  private initNeon() {
    const url = this.configService.get<string>('database.neonDatabaseUrl');
    if (!url) {
      this.logger.warn('NEON_DATABASE_URL not configured');
      return;
    }
    try {
      this.neonClient = postgres(url, { ssl: 'require', max: 10, idle_timeout: 20, connect_timeout: 10 });
      this.neonDb = drizzle(this.neonClient, { schema: fullSchema });
      this.logger.log('Neon PostgreSQL client initialized');

      const readingLogsUrl = this.configService.get<string>('database.neonReadingLogsDatabaseUrl');
      if (readingLogsUrl) {
        this.readingLogsClient = postgres(readingLogsUrl, {
          ssl: 'require',
          max: 5,
          idle_timeout: 20,
          connect_timeout: 10,
        });
        this.readingLogsDb = drizzle(this.readingLogsClient, { schema: fullSchema });
        this.logger.log('Least-privilege reading activity database client initialized');
      } else {
        this.logger.warn('NEON_READING_LOGS_DATABASE_URL is not configured; reading activity access will fail closed.');
      }
    } catch (error) {
      this.logger.error('Neon PostgreSQL client initialization failed', error instanceof Error ? error.stack : undefined);
    }
  }

  private initSupabase() {
    const supabaseUrl = this.configService.get<string>('supabase.url');
    const serviceRoleKey = this.configService.get<string>('supabase.serviceRoleKey');
    if (supabaseUrl && serviceRoleKey) {
      this.supabaseRestClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
    }

    const url = this.configService.get<string>('database.databaseUrl');
    if (!url) {
      this.logger.warn('DATABASE_URL not configured; account reads can use the Supabase REST fallback when configured.');
      return;
    }
    try {
      const isSupabase = url.includes('supabase.co') || url.includes('pooler.supabase.com');
      this.supabaseClient = postgres(url, {
        prepare: false,
        ssl: isSupabase ? 'require' : undefined,
        max: 10,
        idle_timeout: 20,
        connect_timeout: 10,
      });
      this.supabaseDb = drizzle(this.supabaseClient, { schema: fullSchema });
      this.logger.log('Supabase PostgreSQL client initialized');
    } catch (error) {
      this.logger.error('Supabase PostgreSQL client initialization failed', error instanceof Error ? error.stack : undefined);
    }
  }

  /** Content is Neon-owned. Supabase is used only when Neon is not configured. */
  getContentDb(): any {
    const db = this.activeContentDb ?? this.neonDb ?? this.supabaseDb;
    if (!db) throw new ServiceUnavailableException('No content database is configured.');
    return db;
  }

  /**
   * Execute reading_logs queries under a transaction-local, verified user
   * identity. The dedicated database role has NOBYPASSRLS and only the table
   * privileges required for personal and teacher/group reading activity.
   */
  async withReadingLogsDb<T>(userId: string, operation: (tx: any) => Promise<T>): Promise<T> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      throw new ServiceUnavailableException('A verified user identity is required for reading activity.');
    }
    if (!this.readingLogsDb) {
      throw new ServiceUnavailableException('Secure reading activity storage is not configured.');
    }
    return this.readingLogsDb.transaction(async (tx: any) => {
      await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
      return operation(tx);
    });
  }

  /** Account/profile writes are owned by Supabase PostgreSQL; never silently write them to Neon. */
  getAccountDb(): any {
    if (!this.supabaseDb) throw new ServiceUnavailableException('The account database is unavailable.');
    return this.supabaseDb;
  }

  /** Supabase REST fallback for account reads when direct PostgreSQL connectivity fails. */
  getAccountRestClient(): any {
    if (!this.supabaseRestClient) {
      throw new ServiceUnavailableException('The Supabase account REST client is unavailable.');
    }
    return this.supabaseRestClient;
  }

  /** @deprecated Use getContentDb() or getAccountDb() to make data ownership explicit. */
  getDb(): any {
    return this.getContentDb();
  }

  getNeonDb(): any { return this.neonDb; }
  getSupabaseDb(): any { return this.supabaseDb; }

  async checkSchemaHealth(): Promise<{
    neon: { checked: boolean; missingTables: string[] };
    supabase: { checked: boolean; missingTables: string[] };
  }> {
    const inspect = async (
      client: ReturnType<typeof postgres> | null,
      expectedTables: string[],
    ): Promise<{ checked: boolean; missingTables: string[] }> => {
      if (!client) return { checked: false, missingTables: expectedTables };
      try {
        const rows = await client`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`;
        const existing = new Set(rows.map((row: { table_name: string }) => row.table_name));
        return {
          checked: true,
          missingTables: expectedTables.filter((tableName) => !existing.has(tableName)),
        };
      } catch (error) {
        this.logger.warn(`Database schema inspection failed: ${error instanceof Error ? error.message : 'unknown error'}`);
        return { checked: false, missingTables: expectedTables };
      }
    };

    const [neon, directSupabase] = await Promise.all([
      inspect(this.neonClient, [
        'users', 'communities', 'groups', 'group_members', 'reading_logs',
        'bible_translations', 'bible_verses', 'hymns', 'devotionals',
        'chat_messages', 'chat_bulk_snapshots', 'notifications', 'audit_logs',
      ]),
      inspect(this.supabaseClient, ['users']),
    ]);
    let supabase = directSupabase;
    if (!supabase.checked && this.supabaseRestClient) {
      try {
        const { error } = await this.supabaseRestClient
          .from('users')
          .select('id', { count: 'exact', head: true });
        supabase = error
          ? { checked: false, missingTables: ['users'] }
          : { checked: true, missingTables: [] };
      } catch {
        supabase = { checked: false, missingTables: ['users'] };
      }
    }
    return { neon, supabase };
  }

  async checkHealth(): Promise<{
    neon: { connected: boolean; latencyMs?: number; error?: string };
    supabase: { connected: boolean; latencyMs?: number; error?: string };
  }> {
    const result = {
      neon: { connected: false } as { connected: boolean; latencyMs?: number; error?: string },
      supabase: { connected: false } as { connected: boolean; latencyMs?: number; error?: string },
    };
    if (this.neonClient) {
      try {
        const start = Date.now();
        await this.neonClient`SELECT 1`;
        result.neon = { connected: true, latencyMs: Date.now() - start };
      } catch (error: any) {
        result.neon = { connected: false, error: typeof error?.code === 'string' ? error.code : 'connection_failed' };
      }
    } else result.neon = { connected: false, error: 'not_configured' };

    if (this.supabaseClient) {
      try {
        const start = Date.now();
        await this.supabaseClient`SELECT 1`;
        result.supabase = { connected: true, latencyMs: Date.now() - start };
      } catch (error: any) {
        result.supabase = { connected: false, error: typeof error?.code === 'string' ? error.code : 'connection_failed' };
      }
    } else result.supabase = { connected: false, error: 'not_configured' };
    // Prefer Neon whenever healthy. Fall back to Supabase only for content reads;
    // account and application writes remain pinned to their owning database.
    this.activeContentDb = result.neon.connected ? this.neonDb : result.supabase.connected ? this.supabaseDb : null;
    return result;
  }
}
