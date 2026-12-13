/**
 * Offline-first, account-scoped reading tracker for React Native / Expo.
 * Queue entries remain on-device until the authenticated API confirms each batch.
 */
import { getMobileAuthToken, supabase } from './supabase';

export interface ReadingLogPayload {
  contentId: string;
  contentType: 'bible_chapter' | 'devotional' | 'reading_assignment';
  bookNumber?: number;
  chapter?: number;
  timeSpent: number;
  scrollDepth: number;
  completedAt: string;
  clientLogId: string;
  groupId?: number;
  /** Local-only ownership key; stripped before sending to the API. */
  userId: string | null;
}

const STORAGE_KEY = '@daily_love_offline_reading_queue_v2';
const COMPLETED_PREFIX = '@daily_love_completed_reading_v1';
const MAX_BATCH_SIZE = 100;

class StorageAdapter {
  private memoryCache = new Map<string, string>();

  private getAsyncStorage() {
    try {
      const mod = require('@react-native-async-storage/async-storage');
      return mod?.default ?? mod;
    } catch {
      return null;
    }
  }

  async getItem(key: string): Promise<string | null> {
    const asyncStorage = this.getAsyncStorage();
    if (asyncStorage) {
      try { return await asyncStorage.getItem(key); } catch {}
    }
    try {
      if (typeof window !== 'undefined' && window.localStorage) return window.localStorage.getItem(key);
    } catch {}
    return this.memoryCache.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    const asyncStorage = this.getAsyncStorage();
    if (asyncStorage) {
      try { await asyncStorage.setItem(key, value); return; } catch {}
    }
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value);
        return;
      }
    } catch {}
    this.memoryCache.set(key, value);
  }
}

const storage = new StorageAdapter();

function generateClientUuid(): string {
  return `log_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
}

export class ReadingTrackerService {
  private static isSyncing = false;

  static async getQueue(userId?: string): Promise<ReadingLogPayload[]> {
    try {
      const raw = await storage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as ReadingLogPayload[];
      if (!Array.isArray(parsed)) return [];
      return userId ? parsed.filter((item) => item.userId === userId) : parsed;
    } catch (error) {
      console.warn('[ReadingTracker] Failed to read queue:', error);
      return [];
    }
  }

  static async getCurrentUserQueue(): Promise<ReadingLogPayload[]> {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      return session?.user.id ? this.getQueue(session.user.id) : [];
    } catch {
      return [];
    }
  }

  static async isCompletedForCurrentUser(contentId: string): Promise<boolean> {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const userId = session?.user.id ?? 'guest';
      const key = `${COMPLETED_PREFIX}:${userId}:${contentId}`;
      if (await storage.getItem(key) === 'true') return true;
      if (!session?.user.id) return false;
      const queue = await this.getQueue(userId);
      return queue.some((item) => item.contentId === contentId);
    } catch {
      return false;
    }
  }

  static async recordReading(params: {
    contentId: string;
    contentType?: 'bible_chapter' | 'devotional' | 'reading_assignment';
    bookNumber?: number;
    chapter?: number;
    timeSpentSeconds: number;
    scrollDepth?: number;
    groupId?: number;
  }): Promise<ReadingLogPayload> {
    const { data: { session } } = await supabase.auth.getSession();
    const userId = session?.user.id ?? null;
    const payload: ReadingLogPayload = {
      contentId: params.contentId,
      contentType: params.contentType ?? 'bible_chapter',
      bookNumber: params.bookNumber,
      chapter: params.chapter,
      timeSpent: Math.max(1, params.timeSpentSeconds),
      scrollDepth: Math.min(100, Math.max(0, params.scrollDepth ?? 100)),
      completedAt: new Date().toISOString(),
      clientLogId: generateClientUuid(),
      groupId: params.groupId,
      userId,
    };

    // Guest completion is local only. Never sync it under a later user's token.
    if (!userId) {
      await storage.setItem(`${COMPLETED_PREFIX}:guest:${params.contentId}`, 'true');
      return payload;
    }

    const completionKey = `${COMPLETED_PREFIX}:${userId}:${params.contentId}`;
    const allQueue = await this.getQueue();
    const today = new Date().toISOString().split('T')[0];
    const existing = allQueue.find((item) =>
      item.userId === userId && item.contentId === params.contentId && item.completedAt.startsWith(today),
    );
    if (existing) {
      await storage.setItem(completionKey, 'true');
      return existing;
    }

    allQueue.push(payload);
    await storage.setItem(STORAGE_KEY, JSON.stringify(allQueue));
    await storage.setItem(completionKey, 'true');
    console.log(`[ReadingTracker] Queued ${params.contentId} for account ${userId}. Queue size: ${allQueue.length}`);
    void this.syncQueue();
    return payload;
  }

  static async syncQueue(options?: { apiUrl?: string; authToken?: string }): Promise<{ synced: number; remaining: number }> {
    if (this.isSyncing) {
      return { synced: 0, remaining: (await this.getCurrentUserQueue()).length };
    }

    let session: Awaited<ReturnType<typeof supabase.auth.getSession>>['data']['session'] = null;
    try {
      const result = await supabase.auth.getSession();
      session = result.data.session;
    } catch {
      return { synced: 0, remaining: 0 };
    }
    const userId = session?.user.id;
    const token = options?.authToken ?? session?.access_token ?? await getMobileAuthToken();
    if (!userId || !token) return { synced: 0, remaining: 0 };

    const queue = await this.getQueue(userId);
    if (queue.length === 0) return { synced: 0, remaining: 0 };

    this.isSyncing = true;
    const apiUrl = (options?.apiUrl ?? process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
    let synced = 0;

    try {
      for (let offset = 0; offset < queue.length; offset += MAX_BATCH_SIZE) {
        const batch = queue.slice(offset, offset + MAX_BATCH_SIZE);
        const batchIds = new Set(batch.map((item) => item.clientLogId));
        const apiLogs = batch.map((item) => {
          const { userId: localUserId, ...log } = item;
          void localUserId;
          return log;
        });
        const response = await fetch(`${apiUrl}/api/tracking/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ logs: apiLogs }),
        });
        if (!response.ok) throw new Error(`Sync HTTP ${response.status}`);
        const result = await response.json() as { success?: boolean; syncedCount?: number; duplicateSkippedCount?: number };
        if (result.success !== true) throw new Error('The reading service did not confirm synchronization.');

        // Remove only the batch confirmed by the API; preserve new entries and other users' queues.
        const allCurrent = await this.getQueue();
        const remainingAll = allCurrent.filter((item) => !(item.userId === userId && batchIds.has(item.clientLogId)));
        await storage.setItem(STORAGE_KEY, JSON.stringify(remainingAll));
        synced += batch.length;
      }
    } catch (error) {
      console.warn('[ReadingTracker] Sync deferred; queued records are retained:', error);
    } finally {
      this.isSyncing = false;
    }

    return { synced, remaining: (await this.getQueue(userId)).length };
  }
}
