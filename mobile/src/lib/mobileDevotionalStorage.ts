import { Platform } from 'react-native';
type SQLiteDatabase = import('expo-sqlite').SQLiteDatabase;
import type { MobileDevotional } from './api-client';

const DATABASE_NAME = 'daily-love-for-jesus-offline.db';
const MAX_CACHED_DEVOTIONALS = 30;

let databasePromise: Promise<SQLiteDatabase> | null = null;

async function getDatabase(): Promise<SQLiteDatabase> {
  if (!databasePromise) {
    databasePromise = (async () => {
      // expo-sqlite is native-only in this Expo SDK. Keep the module out of
      // the web runtime and let the API client's AsyncStorage cache serve web.
      if (Platform.OS === 'web') {
        throw new Error('SQLite devotional storage is unavailable on web.');
      }
      const { openDatabaseAsync } = require('expo-sqlite') as typeof import('expo-sqlite');
      const database = await openDatabaseAsync(DATABASE_NAME);
      await database.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS offline_key_value (
          storage_key TEXT PRIMARY KEY NOT NULL,
          storage_value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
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


/**
 * Durable key-value storage for offline queues and small app state.
 * Returns null/false when SQLite is unavailable so callers can use a fallback.
 */
export async function getOfflineStorageValue(key: string): Promise<string | null> {
  try {
    const database = await getDatabase();
    const row = await database.getFirstAsync<{ storage_value: string }>(
      'SELECT storage_value FROM offline_key_value WHERE storage_key = ? LIMIT 1',
      key,
    );
    return row?.storage_value ?? null;
  } catch (error) {
    console.warn('[mobileDevotionalStorage] SQLite queue read unavailable:', error);
    return null;
  }
}

export async function setOfflineStorageValue(key: string, value: string): Promise<boolean> {
  try {
    const database = await getDatabase();
    await database.runAsync(
      `INSERT INTO offline_key_value (storage_key, storage_value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(storage_key) DO UPDATE SET
         storage_value = excluded.storage_value,
         updated_at = excluded.updated_at`,
      key,
      value,
      Date.now(),
    );
    return true;
  } catch (error) {
    console.warn('[mobileDevotionalStorage] SQLite queue write unavailable:', error);
    return false;
  }
}
