import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import type { MobileDevotional } from './api-client';

const DATABASE_NAME = 'daily-love-for-jesus-offline.db';
const MAX_CACHED_DEVOTIONALS = 30;

let databasePromise: Promise<SQLiteDatabase> | null = null;

async function getDatabase(): Promise<SQLiteDatabase> {
  if (!databasePromise) {
    databasePromise = (async () => {
      const database = await openDatabaseAsync(DATABASE_NAME);
      await database.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS offline_devotionals (
          id INTEGER PRIMARY KEY NOT NULL,
          devotional_date TEXT NOT NULL,
          payload TEXT NOT NULL,
          cached_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_offline_devotionals_date
          ON offline_devotionals (devotional_date DESC, cached_at DESC);
      `);
      return database;
    })().catch((error) => {
      databasePromise = null;
      throw error;
    });
  }

  return databasePromise;
}

function parseDevotional(payload: string): MobileDevotional | null {
  try {
    const devotional = JSON.parse(payload) as MobileDevotional;
    return devotional && Number.isFinite(devotional.id) ? devotional : null;
  } catch {
    return null;
  }
}

/**
 * Store the newest public devotionals in the app's private SQLite database.
 * The cache is deliberately bounded so older copies do not grow indefinitely.
 */
export async function cacheDevotionals(devotionals: MobileDevotional[]): Promise<void> {
  if (!devotionals.length) return;

  try {
    const database = await getDatabase();
    const cachedAt = Date.now();

    await database.withTransactionAsync(async () => {
      for (const devotional of devotionals) {
        if (!Number.isFinite(devotional.id) || !devotional.devotionalDate) continue;

        await database.runAsync(
          `INSERT INTO offline_devotionals (id, devotional_date, payload, cached_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             devotional_date = excluded.devotional_date,
             payload = excluded.payload,
             cached_at = excluded.cached_at`,
          devotional.id,
          devotional.devotionalDate,
          JSON.stringify(devotional),
          cachedAt,
        );
      }

      await database.runAsync(
        `DELETE FROM offline_devotionals
         WHERE id NOT IN (
           SELECT id FROM offline_devotionals
           ORDER BY devotional_date DESC, cached_at DESC
           LIMIT ?
         )`,
        MAX_CACHED_DEVOTIONALS,
      );
    });
  } catch (error) {
    // A cache write must never prevent the online devotional from being shown.
    console.warn('[mobileDevotionalStorage] Could not cache devotionals:', error);
  }
}

export async function getCachedDevotionals(
  limit = MAX_CACHED_DEVOTIONALS,
  offset = 0,
): Promise<{ items: MobileDevotional[]; total: number }> {
  try {
    const database = await getDatabase();
    const [rows, count] = await Promise.all([
      database.getAllAsync<{ payload: string }>(
        `SELECT payload FROM offline_devotionals
         ORDER BY devotional_date DESC, cached_at DESC
         LIMIT ? OFFSET ?`,
        Math.max(1, Math.min(limit, MAX_CACHED_DEVOTIONALS)),
        Math.max(0, offset),
      ),
      database.getFirstAsync<{ total: number }>(
        'SELECT COUNT(*) AS total FROM offline_devotionals',
      ),
    ]);

    return {
      items: rows.map((row) => parseDevotional(row.payload)).filter(
        (item): item is MobileDevotional => item !== null,
      ),
      total: count?.total ?? 0,
    };
  } catch (error) {
    console.warn('[mobileDevotionalStorage] Could not read cached devotionals:', error);
    return { items: [], total: 0 };
  }
}

export async function getCachedDevotional(id: number): Promise<MobileDevotional | null> {
  try {
    const database = await getDatabase();
    const row = await database.getFirstAsync<{ payload: string }>(
      'SELECT payload FROM offline_devotionals WHERE id = ? LIMIT 1',
      id,
    );
    return row ? parseDevotional(row.payload) : null;
  } catch (error) {
    console.warn('[mobileDevotionalStorage] Could not read cached devotional:', error);
    return null;
  }
}

/** Remove older cached copies, keeping the newest 30 devotional entries. */
export async function pruneDevotionalCache(): Promise<void> {
  try {
    const database = await getDatabase();
    await database.runAsync(
      `DELETE FROM offline_devotionals
       WHERE id NOT IN (
         SELECT id FROM offline_devotionals
         ORDER BY devotional_date DESC, cached_at DESC
         LIMIT ?
       )`,
      MAX_CACHED_DEVOTIONALS,
    );
  } catch (error) {
    console.warn('[mobileDevotionalStorage] Could not prune devotional cache:', error);
  }
}
