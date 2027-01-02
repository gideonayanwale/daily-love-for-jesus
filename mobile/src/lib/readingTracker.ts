import { AppState } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import { getDurableValue, setDurableValue } from './durableStorage';
/**
 * Offline-first Reading Activity Tracker for React Native / Expo
 *
 * Features:
 * - Records reading logs locally (AsyncStorage / persistent storage fallback)
 * - Automatically detects network reconnection and dispatches batch sync to /api/tracking/sync
 * - Deduplicates using UUID clientLogId
 * - Race-condition safe: new logs added during a sync flight are never lost
 */

import { getMobileSessionContext } from './supabase';
import { recordMobileActivity } from './activitySync';
import { getApiBaseUrl } from './api-client';

export interface ReadingLogPayload {
  contentId: string;       // e.g. "bible:40:5" (Matthew 5) or "devotional:12"
  contentType: "bible_chapter" | "devotional" | "hymn" | "reading_assignment";
  bookNumber?: number;
  chapter?: number;
  translationCode?: string;
  translation?: string;
  startVerse?: number;
  endVerse?: number;
  timeSpent: number;       // In seconds
  versesRead?: number;
  scrollDepth: number;     // 0-100 percentage
  completedAt: string;     // ISO timestamp
  clientLogId: string;     // Unique UUID for idempotency
  sessionId: string;       // Shared by activity segments from one reading visit
  groupId?: number;
  /** Local-only account owner; stripped before upload. */
  ownerUserId?: string | null;
}

const STORAGE_KEY = "@daily_love_offline_reading_queue_v1";

// SQLite-backed adapter. Existing AsyncStorage values are imported once by durableStorage.
class StorageAdapter {
  getItem(key: string): Promise<string | null> {
    return getDurableValue(key);
  }

  setItem(key: string, value: string): Promise<void> {
    return setDurableValue(key, value);
  }
}
const storage = new StorageAdapter();

function generateSessionUuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.random() * 16 | 0;
    return (character === 'x' ? random : (random & 0x3 | 0x8)).toString(16);
  });
}

function generateClientUuid(): string {
  return "log_" + Date.now() + "_" + Math.random().toString(36).substring(2, 9);
}

export class ReadingTrackerService {
  private static isSyncing = false;
  private static queueMutation: Promise<void> = Promise.resolve();
  private static autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private static appStateSubscription: { remove: () => void } | null = null;
  private static networkSubscription: (() => void) | null = null;

  /** Serialize queue read-modify-write operations so concurrent events cannot overwrite each other. */
  private static async withQueueLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.queueMutation;
    let release!: () => void;
    this.queueMutation = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  /** Retry queued reading activity while the app is active; failures remain queued. */
  static startAutoSync(): void {
    if (this.autoSyncTimer) return;
    const syncWhenActive = () => {
      if (AppState.currentState === 'active') void this.syncQueue();
    };
    this.appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncWhenActive();
    });
    this.networkSubscription = NetInfo.addEventListener((state) => {
      if (state.isConnected && state.isInternetReachable !== false) syncWhenActive();
    });
    this.autoSyncTimer = setInterval(syncWhenActive, 30_000);
    syncWhenActive();
  }

  static stopAutoSync(): void {
    if (this.autoSyncTimer) clearInterval(this.autoSyncTimer);
    this.autoSyncTimer = null;
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
    this.networkSubscription?.();
    this.networkSubscription = null;
  }

  /**
   * Retrieves the current offline queue of un-synced reading logs.
   */
  static async getQueue(): Promise<ReadingLogPayload[]> {
    try {
      const raw = await storage.getItem(STORAGE_KEY);
      if (!raw) return [];
      return JSON.parse(raw);
    } catch (err) {
      console.warn("[ReadingTracker] Failed to read queue:", err);
      return [];
    }
  }

  /**
   * Records a completed reading event to local offline storage.
   */
  static async recordReading(params: {
    contentId: string;
    contentType?: "bible_chapter" | "devotional" | "hymn" | "reading_assignment";
    bookNumber?: number;
    chapter?: number;
    translationCode?: string;
    translation?: string;
    startVerse?: number;
    endVerse?: number;
    timeSpentSeconds: number;
    versesRead?: number;
    scrollDepth?: number;
    groupId?: number;
  }): Promise<ReadingLogPayload> {
    const payload = await this.withQueueLock(async () => {
      const queue = await this.getQueue();
      const session = await getMobileSessionContext();
      const ownerUserId = session?.userId ?? null;

      // Deduplicate only within the account whose local activity queue owns the event.
      const recentDuplicate = queue.find((item) =>
        item.ownerUserId === ownerUserId
        && item.contentId === params.contentId
        && Date.now() - new Date(item.completedAt).getTime() < 30_000
      );
      if (recentDuplicate) return recentDuplicate;

      const next: ReadingLogPayload = {
        contentId: params.contentId,
        contentType: params.contentType ?? "bible_chapter",
        bookNumber: params.bookNumber,
        chapter: params.chapter,
        translationCode: params.translationCode ?? params.translation,
        translation: params.translation ?? params.translationCode,
        startVerse: params.startVerse,
        endVerse: params.endVerse,
        timeSpent: Math.max(1, params.timeSpentSeconds),
        versesRead: params.versesRead ?? 0,
        scrollDepth: params.scrollDepth ?? 100,
        completedAt: new Date().toISOString(),
        clientLogId: generateClientUuid(),
        sessionId: generateSessionUuid(),
        groupId: params.groupId,
        ownerUserId,
      };

      queue.push(next);
      await storage.setItem(STORAGE_KEY, JSON.stringify(queue));
      console.log(`[ReadingTracker] Logged offline event for ${params.contentId}. Queue size: ${queue.length}`);
      return next;
    });

    if (payload.ownerUserId) {
      void recordMobileActivity('reading.activity_recorded', {
        contentId: params.contentId,
        contentType: payload.contentType,
        bookNumber: payload.bookNumber ?? null,
        chapter: payload.chapter ?? null,
      }).catch(() => undefined);
    }
    void this.syncQueue();
    return payload;
  }

  /**
   * Flushes the offline queue by batch posting logs to POST /api/tracking/sync.
   * Race-condition safe: snapshots the synced IDs before the network request,
   * then only removes those specific items on success — preserving any new logs
   * that were added while the request was in flight.
   */
  static async syncQueue(options?: { apiUrl?: string; authToken?: string }): Promise<{
    synced: number;
    remaining: number;
  }> {
    if (this.isSyncing) {
      const activeSession = await getMobileSessionContext();
      const activeQueue = await this.getQueue();
      return {
        synced: 0,
        remaining: activeSession
          ? activeQueue.filter((item) => item.ownerUserId === activeSession.userId).length
          : activeQueue.length,
      };
    }

    // Claim the sync guard before any await so overlapping reconnect/timer events cannot replay twice.
    this.isSyncing = true;
    let session: Awaited<ReturnType<typeof getMobileSessionContext>> = null;
    const processedIds = new Set<string>();
    let processedCount = 0;

    const persistAcknowledged = async (): Promise<number> => {
      if (!session) return (await this.getQueue()).length;
      return this.withQueueLock(async () => {
        const currentQueue = await this.getQueue();
        const remainingQueue = currentQueue.filter((item) =>
          !(item.ownerUserId === session!.userId && processedIds.has(item.clientLogId))
        );
        await storage.setItem(STORAGE_KEY, JSON.stringify(remainingQueue));
        return remainingQueue.filter((item) => item.ownerUserId === session!.userId).length;
      });
    };

    try {
      session = await getMobileSessionContext();
      const queue = await this.withQueueLock(() => this.getQueue());
      if (!session) return { synced: 0, remaining: queue.length };

      // Anonymous legacy events and other users' records stay on-device and are never sent cross-account.
      const ownedQueue = queue.filter((item) => item.ownerUserId === session!.userId);
      if (ownedQueue.length === 0) return { synced: 0, remaining: 0 };

      const network = await NetInfo.fetch();
      if (!network.isConnected || network.isInternetReachable === false) {
        return { synced: 0, remaining: ownedQueue.length };
      }

      const token = options?.authToken ?? session.accessToken;
      if (!token) throw new Error('A signed-in access token is required to sync reading activity.');
      const apiUrl = (options?.apiUrl ?? getApiBaseUrl()).replace(/\/$/, '');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      };

      // The server accepts bounded batches; retain a batch unless every item is acknowledged.
      for (let offset = 0; offset < ownedQueue.length; offset += 100) {
        const batch = ownedQueue.slice(offset, offset + 100);
        const serverBatch = batch.map(({ ownerUserId: _ownerUserId, ...log }) => log);
        const response = await fetch(`${apiUrl}/api/tracking/sync`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ logs: serverBatch }),
        });
        if (!response.ok) throw new Error(`Sync HTTP ${response.status} after ${processedCount} records`);
        const result = await response.json() as { acceptedCount?: number; syncedCount?: number };
        if (!Number.isInteger(result?.acceptedCount) || result.acceptedCount !== batch.length) {
          throw new Error(`Sync acknowledgement mismatch: expected ${batch.length}, received ${String(result?.acceptedCount)}`);
        }
        for (const item of batch) processedIds.add(item.clientLogId);
        processedCount += batch.length;
      }

      const remaining = await persistAcknowledged();
      console.log(`[ReadingTracker] Sync succeeded! Processed ${processedCount} records.`);
      return { synced: processedCount, remaining };
    } catch (error) {
      const remaining = await persistAcknowledged();
      console.warn('[ReadingTracker] Partial/offline sync; remaining records will retry:', error);
      return { synced: processedCount, remaining };
    } finally {
      this.isSyncing = false;
    }
  }
}
