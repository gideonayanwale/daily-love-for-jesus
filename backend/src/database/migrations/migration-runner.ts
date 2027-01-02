import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import postgres from 'postgres';

export interface NeonMigration {
  name: string;
  checksum: string;
  sql: string;
}

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
}

export interface MigrationRunnerOptions {
  directory?: string;
  onLog?: (message: string) => void;
}

const MIGRATION_NAME_PATTERN = /^\d{8}_\d{3}_[a-z0-9_-]+\.sql$/i;
const MIGRATION_LOCK_KEY = "daily-love-for-jesus:backend-neon-migrations";

export async function discoverNeonMigrations(directory = __dirname): Promise<NeonMigration[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && MIGRATION_NAME_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  const migrations: NeonMigration[] = [];
  for (const name of names) {
    const sql = await readFile(path.join(directory, name), 'utf8');
    if (!sql.trim()) {
      throw new Error(`Migration file ${name} is empty.`);
    }
    migrations.push({
      name,
      checksum: createHash('sha256').update(sql, 'utf8').digest('hex'),
      sql,
    });
  }
  return migrations;
}

/**
 * Applies backend-owned content migrations to Neon only.
 *
 * Each migration and its ledger row commit together. A transaction-scoped
 * advisory lock serializes concurrent application instances. Applied files
 * are immutable: changing a file after it has been recorded is a hard error.
 */
export async function runNeonMigrations(
  databaseUrl: string,
  options: MigrationRunnerOptions = {},
): Promise<MigrationRunResult> {
  if (!databaseUrl.trim()) {
    throw new Error('NEON_DATABASE_URL is required; this runner never falls back to Supabase DATABASE_URL.');
  }

  const migrations = await discoverNeonMigrations(options.directory ?? __dirname);
  if (migrations.length === 0) {
    throw new Error('No backend SQL migration files were found.');
  }

  const log = options.onLog ?? ((message: string) => console.log(`[neon-migrations] ${message}`));
  const client = postgres(databaseUrl, {
    ssl: 'require',
    max: 1,
    connect_timeout: 10,
    idle_timeout: 10,
    prepare: false,
  });
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    for (const migration of migrations) {
      try {
        const wasApplied = await client.begin(async (tx) => {
          await tx.unsafe(
            'SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',
            [MIGRATION_LOCK_KEY],
          );
          await tx.unsafe(`
            CREATE TABLE IF NOT EXISTS public.dlfj_backend_migrations (
              migration_name varchar(255) PRIMARY KEY,
              checksum varchar(64) NOT NULL,
              applied_at timestamptz NOT NULL DEFAULT now()
            )
          `);

          const records = await tx.unsafe(
            'SELECT checksum FROM public.dlfj_backend_migrations WHERE migration_name = $1 LIMIT 1',
            [migration.name],
          ) as Array<{ checksum: string }>;

          if (records.length > 0) {
            if (records[0].checksum !== migration.checksum) {
              throw new Error(
                `Applied migration ${migration.name} has changed. Add a new migration instead of editing an applied file.`,
              );
            }
            return false;
          }

          await tx.unsafe(migration.sql);
          await tx.unsafe(
            'INSERT INTO public.dlfj_backend_migrations (migration_name, checksum) VALUES ($1, $2)',
            [migration.name, migration.checksum],
          );
          return true;
        });

        if (wasApplied) {
          applied.push(migration.name);
          log(`Applied ${migration.name}`);
        } else {
          skipped.push(migration.name);
          log(`Already applied ${migration.name}`);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown database error';
        throw new Error(`Failed to apply Neon migration ${migration.name}: ${reason}`);
      }
    }
  } finally {
    await client.end({ timeout: 5 }).catch(() => undefined);
  }

  return { applied, skipped };
}
