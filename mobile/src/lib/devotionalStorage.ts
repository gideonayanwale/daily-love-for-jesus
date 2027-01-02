import AsyncStorage from '@react-native-async-storage/async-storage';

const ARCHIVE_KEY = '@daily_love_devotional_archive_v1';
const DEFAULT_RETENTION = 45;

type CachedDevotional = {
  id: number;
  devotionalDate?: string | null;
  createdAt?: string | null;
};

async function readArchive<T extends CachedDevotional>(): Promise<T[]> {
  try {
    const raw = await AsyncStorage.getItem(ARCHIVE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch (error) {
    console.warn('[DevotionalStorage] Could not read local archive:', error);
    return [];
  }
}

function timestamp(item: CachedDevotional): number {
  const value = item.devotionalDate || item.createdAt;
  const parsed = value ? new Date(value).getTime() : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Keep a bounded, de-duplicated archive so devotional storage cannot grow indefinitely. */
export async function cacheDevotionals<T extends CachedDevotional>(
  items: T[],
  retention = DEFAULT_RETENTION,
): Promise<void> {
  const existing = await readArchive<T>();
  const byId = new Map<number, T>();
  for (const item of existing) byId.set(item.id, item);
  for (const item of items) byId.set(item.id, item);
  const bounded = [...byId.values()]
    .sort((a, b) => timestamp(b) - timestamp(a))
    .slice(0, Math.max(1, retention));
  try {
    await AsyncStorage.setItem(ARCHIVE_KEY, JSON.stringify(bounded));
  } catch (error) {
    console.warn('[DevotionalStorage] Could not persist local archive:', error);
  }
}

export async function getCachedDevotionals<T extends CachedDevotional>(): Promise<T[]> {
  return readArchive<T>();
}

export async function getCachedDevotional<T extends CachedDevotional>(id: number): Promise<T | null> {
  const items = await readArchive<T>();
  return items.find((item) => item.id === id) ?? null;
}

/** Explicitly remove the oldest cached entries while preserving the newest items. */
export async function pruneCachedDevotionals(keep = DEFAULT_RETENTION): Promise<number> {
  const items = await readArchive();
  const bounded = items.sort((a, b) => timestamp(b) - timestamp(a)).slice(0, Math.max(0, keep));
  try {
    await AsyncStorage.setItem(ARCHIVE_KEY, JSON.stringify(bounded));
    return items.length - bounded.length;
  } catch (error) {
    console.warn('[DevotionalStorage] Could not prune local archive:', error);
    return 0;
  }
}
