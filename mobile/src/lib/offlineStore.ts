import * as SQLite from 'expo-sqlite';

const DATABASE_NAME = 'daily-love-for-jesus.db';
const MAX_CACHED_DEVOTIONALS = 30;
let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;
let initialized = false;

async function database(): Promise<SQLite.SQLiteDatabase> {
  if (!databasePromise) databasePromise = SQLite.openDatabaseAsync(DATABASE_NAME);
  const db = await databasePromise;
  if (!initialized) {
    await db.execAsync(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS local_kv (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS content_cache (
        content_type TEXT NOT NULL,
        content_key TEXT NOT NULL,
        payload TEXT NOT NULL,
        sort_at TEXT NOT NULL,
        saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_accessed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (content_type, content_key)
      );
      CREATE INDEX IF NOT EXISTS idx_content_cache_type_sort
        ON content_cache(content_type, sort_at DESC);
      CREATE TABLE IF NOT EXISTS offline_outbox (
        id TEXT PRIMARY KEY NOT NULL,
        event_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        owner_user_id TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_offline_outbox_created
        ON offline_outbox(created_at);
      CREATE TABLE IF NOT EXISTS offline_mutation_outbox (
        id TEXT PRIMARY KEY NOT NULL,
        owner_user_id TEXT NOT NULL,
        resource TEXT NOT NULL,
        operation TEXT NOT NULL CHECK(operation IN ('upsert', 'delete')),
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        next_attempt_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_offline_mutation_owner_created
        ON offline_mutation_outbox(owner_user_id, created_at);
    `);
    const outboxColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(offline_outbox)');
    if (!outboxColumns.some((column) => column.name === 'next_attempt_at')) {
      await db.execAsync('ALTER TABLE offline_outbox ADD COLUMN next_attempt_at TEXT');
    }
    if (!outboxColumns.some((column) => column.name === 'owner_user_id')) {
      await db.execAsync('ALTER TABLE offline_outbox ADD COLUMN owner_user_id TEXT');
    }
    await db.execAsync('CREATE INDEX IF NOT EXISTS idx_offline_outbox_owner_created ON offline_outbox(owner_user_id, created_at)');
    initialized = true;
  }
  return db;
}

export async function getLocalValue(key: string): Promise<string | null> {
  const db = await database();
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM local_kv WHERE key = ?', key);
  return row?.value ?? null;
}

export async function setLocalValue(key: string, value: string): Promise<void> {
  const db = await database();
  await db.runAsync(
    'INSERT INTO local_kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    key, value, new Date().toISOString(),
  );
}

export async function removeLocalValue(key: string): Promise<void> {
  const db = await database();
  await db.runAsync('DELETE FROM local_kv WHERE key = ?', key);
}

export async function getLocalKeys(prefix = ''): Promise<string[]> {
  const db = await database();
  const rows = prefix
    ? await db.getAllAsync<{ key: string }>(
        'SELECT key FROM local_kv WHERE substr(key, 1, ?) = ? ORDER BY key',
        prefix.length,
        prefix,
      )
    : await db.getAllAsync<{ key: string }>('SELECT key FROM local_kv ORDER BY key');
  return rows.map((row) => row.key);
}

export async function pruneLocalValues(prefix: string, keep = 500): Promise<number> {
  const db = await database();
  const result = await db.runAsync(
    'DELETE FROM local_kv WHERE key IN (SELECT key FROM local_kv WHERE key LIKE ? ORDER BY updated_at DESC LIMIT -1 OFFSET ?)',
    prefix + '%',
    Math.max(1, keep),
  );
  return result.changes;
}

export async function cacheContent<T>(
  contentType: string,
  contentKey: string,
  payload: T,
  sortAt?: string,
): Promise<void> {
  const db = await database();
  const timestamp = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO content_cache (content_type, content_key, payload, sort_at, saved_at, last_accessed_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(content_type, content_key) DO UPDATE SET
       payload = excluded.payload, sort_at = excluded.sort_at,
       saved_at = excluded.saved_at, last_accessed_at = excluded.last_accessed_at`,
    contentType, contentKey, JSON.stringify(payload), sortAt ?? timestamp, timestamp, timestamp,
  );
}

export async function getCachedContent<T>(contentType: string, contentKey: string): Promise<T | null> {
  const db = await database();
  const row = await db.getFirstAsync<{ payload: string }>(
    'SELECT payload FROM content_cache WHERE content_type = ? AND content_key = ?',
    contentType, contentKey,
  );
  if (!row) return null;
  await db.runAsync(
    'UPDATE content_cache SET last_accessed_at = ? WHERE content_type = ? AND content_key = ?',
    new Date().toISOString(), contentType, contentKey,
  );
  try { return JSON.parse(row.payload) as T; } catch { return null; }
}

export async function cacheDevotional<T extends { id: string | number; date?: string; devotionalDate?: string; createdAt?: string }>(item: T): Promise<void> {
  const sortAt = item.date ?? item.devotionalDate ?? item.createdAt ?? new Date().toISOString();
  await cacheContent('devotional', String(item.id), item, sortAt);
  const db = await database();
  await db.runAsync(
    `DELETE FROM content_cache WHERE content_type = 'devotional' AND content_key NOT IN
     (SELECT content_key FROM content_cache WHERE content_type = 'devotional' ORDER BY sort_at DESC LIMIT ?)`,
    MAX_CACHED_DEVOTIONALS,
  );
}

export async function getCachedDevotionalList<T>(limit = MAX_CACHED_DEVOTIONALS): Promise<T[]> {
  const db = await database();
  const rows = await db.getAllAsync<{ payload: string }>(
    "SELECT payload FROM content_cache WHERE content_type = 'devotional' ORDER BY sort_at DESC LIMIT ?",
    limit,
  );
  return rows.flatMap((row) => {
    try { return [JSON.parse(row.payload) as T]; } catch { return []; }
  });
}

export async function getLatestCachedDevotional<T>(): Promise<T | null> {
  const rows = await getCachedDevotionalList<T>(1);
  return rows[0] ?? null;
}

export async function clearOlderCachedDevotionals(keep = 7): Promise<number> {
  const db = await database();
  const result = await db.runAsync(
    `DELETE FROM content_cache WHERE content_type = 'devotional' AND content_key NOT IN
     (SELECT content_key FROM content_cache WHERE content_type = 'devotional' ORDER BY sort_at DESC LIMIT ?)`,
    Math.max(1, keep),
  );
  return result.changes;
}

export async function pruneCachedDevotionals(keep = 7): Promise<number> {
  return clearOlderCachedDevotionals(keep);
}

export interface OfflineEvent {
  id: string;
  eventType: string;
  payload: unknown;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  ownerUserId: string | null;
}

function createEventId(): string {
  return `evt_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

export async function enqueueOfflineEvent(
  eventType: string,
  payload: unknown,
  id: string,
  ownerUserId: string,
): Promise<string> {
  const db = await database();
  await db.runAsync(
    'INSERT OR IGNORE INTO offline_outbox (id, event_type, payload, created_at, owner_user_id) VALUES (?, ?, ?, ?, ?)',
    id, eventType, JSON.stringify(payload), new Date().toISOString(), ownerUserId,
  );
  return id;
}

export async function getOfflineEvents(ownerUserId: string, limit = 50): Promise<OfflineEvent[]> {
  const db = await database();
  const rows = await db.getAllAsync<{
    id: string;
    event_type: string;
    payload: string;
    created_at: string;
    attempts: number;
    last_error: string | null;
    owner_user_id: string | null;
  }>(
    'SELECT id, event_type, payload, created_at, attempts, last_error, owner_user_id FROM offline_outbox WHERE owner_user_id = ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at LIMIT ?',
    ownerUserId,
    new Date().toISOString(),
    Math.max(1, Math.min(limit, 100)),
  );
  return rows.map((row) => ({
    id: row.id,
    eventType: row.event_type,
    payload: JSON.parse(row.payload),
    createdAt: row.created_at,
    attempts: row.attempts,
    lastError: row.last_error,
    ownerUserId: row.owner_user_id,
  }));
}

export async function removeOfflineEvents(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const db = await database();
  await db.withTransactionAsync(async () => {
    for (const id of ids) await db.runAsync('DELETE FROM offline_outbox WHERE id = ?', id);
  });
}

export async function recordOfflineEventFailure(id: string, error: string): Promise<void> {
  const db = await database();
  const row = await db.getFirstAsync<{ attempts: number }>('SELECT attempts FROM offline_outbox WHERE id = ?', id);
  if (!row) return;
  const delayMs = Math.min(30_000 * (2 ** Math.min(row.attempts, 10)), 6 * 60 * 60 * 1000);
  await db.runAsync(
    'UPDATE offline_outbox SET attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ?',
    error.slice(0, 1000), new Date(Date.now() + delayMs).toISOString(), id,
  );
}

export async function getOfflineQueueCount(ownerUserId?: string): Promise<number> {
  const db = await database();
  const row = ownerUserId
    ? await db.getFirstAsync<{ count: number }>(
        'SELECT count(*) AS count FROM offline_outbox WHERE owner_user_id = ?', ownerUserId,
      )
    : await db.getFirstAsync<{ count: number }>('SELECT count(*) AS count FROM offline_outbox');
  return row?.count ?? 0;
}


export interface OfflineMutationRecord {
  id: string;
  ownerUserId: string;
  resource: string;
  operation: 'upsert' | 'delete';
  payload: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
}

export async function enqueueOfflineMutation(
  id: string,
  ownerUserId: string,
  resource: string,
  operation: 'upsert' | 'delete',
  payload: Record<string, unknown>,
): Promise<void> {
  const db = await database();
  await db.runAsync(
    'INSERT OR IGNORE INTO offline_mutation_outbox (id, owner_user_id, resource, operation, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    id, ownerUserId, resource, operation, JSON.stringify(payload), new Date().toISOString(),
  );
}

export async function getOfflineMutations(
  ownerUserId: string,
  limit = 50,
  resources?: string[],
  includeDeferred = false,
): Promise<OfflineMutationRecord[]> {
  const db = await database();
  const baseSql = 'SELECT id, owner_user_id, resource, operation, payload, created_at, attempts, last_error, next_attempt_at FROM offline_mutation_outbox WHERE owner_user_id = ?';
  const safeLimit = Math.max(1, Math.min(limit, 500));
  const now = new Date().toISOString();
  const dueClause = includeDeferred ? '' : ' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)';
  const rows = resources?.length
    ? await db.getAllAsync<{
        id: string;
        owner_user_id: string;
        resource: string;
        operation: 'upsert' | 'delete';
        payload: string;
        created_at: string;
        attempts: number;
        last_error: string | null;
        next_attempt_at: string | null;
      }>(
        baseSql + dueClause + ' AND resource IN (' + resources.map(() => '?').join(',') + ') ORDER BY created_at, rowid LIMIT ?',
        ownerUserId,
        ...(includeDeferred ? [] : [now]),
        ...resources,
        safeLimit,
      )
    : await db.getAllAsync<{
        id: string;
        owner_user_id: string;
        resource: string;
        operation: 'upsert' | 'delete';
        payload: string;
        created_at: string;
        attempts: number;
        last_error: string | null;
        next_attempt_at: string | null;
      }>(
        baseSql + dueClause + ' ORDER BY created_at, rowid LIMIT ?',
        ownerUserId,
        ...(includeDeferred ? [] : [now]),
        safeLimit,
      );
  return rows.map((row) => ({
    id: row.id,
    ownerUserId: row.owner_user_id,
    resource: row.resource,
    operation: row.operation,
    payload: JSON.parse(row.payload) as Record<string, unknown>,
    createdAt: row.created_at,
    attempts: row.attempts,
    lastError: row.last_error,
    nextAttemptAt: row.next_attempt_at,
  }));
}

export async function updateOfflineMutationPayload(
  id: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const db = await database();
  await db.runAsync(
    'UPDATE offline_mutation_outbox SET payload = ? WHERE id = ?',
    JSON.stringify(payload),
    id,
  );
}

export async function removeOfflineMutations(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const db = await database();
  await db.withTransactionAsync(async () => {
    for (const id of ids) {
      await db.runAsync('DELETE FROM offline_mutation_outbox WHERE id = ?', id);
    }
  });
}

export async function recordOfflineMutationFailure(id: string, error: string): Promise<void> {
  const db = await database();
  const row = await db.getFirstAsync<{ attempts: number }>(
    'SELECT attempts FROM offline_mutation_outbox WHERE id = ?', id,
  );
  if (!row) return;
  const delayMs = Math.min(30_000 * (2 ** Math.min(row.attempts, 10)), 6 * 60 * 60 * 1000);
  await db.runAsync(
    'UPDATE offline_mutation_outbox SET attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ?',
    error.slice(0, 1000),
    new Date(Date.now() + delayMs).toISOString(),
    id,
  );
}

export async function getOfflineMutationCount(
  ownerUserId?: string,
  resources?: string[],
): Promise<number> {
  const db = await database();
  const filters: string[] = [];
  const params: (string | number)[] = [];

  if (ownerUserId) {
    filters.push('owner_user_id = ?');
    params.push(ownerUserId);
  }
  if (resources?.length) {
    filters.push(`resource IN (${resources.map(() => '?').join(',')})`);
    params.push(...resources);
  }

  const where = filters.length ? ` WHERE ${filters.join(' AND ')}` : '';
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT count(*) AS count FROM offline_mutation_outbox${where}`,
    ...params,
  );
  return row?.count ?? 0;
}
