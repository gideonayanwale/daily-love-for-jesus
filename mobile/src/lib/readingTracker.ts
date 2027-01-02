import { AppState } from "react-native";
/**
 * Offline-first Reading Activity Tracker for React Native / Expo
 *
 * Features:
 * - Records reading logs locally (AsyncStorage / persistent storage fallback)
 * - Automatically detects network reconnection and dispatches batch sync to /api/tracking/sync
 * - Deduplicates using UUID clientLogId
 * - Race-condition safe: new logs added during a sync flight are never lost
 */

import { getMobileAuthToken } from './supabase';
import { getOfflineStorageValue, setOfflineStorageValue } from './mobileDevotionalStorage';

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
}

const STORAGE_KEY = "@daily_love_offline_reading_queue_v1";

// Safe cross-platform storage adapter
class StorageAdapter {
  private memoryCache: Map<string, string> = new Map();

  private getAsyncStorage() {
    try {
      const mod = require("@react-native-async-storage/async-storage");
      // Support both CommonJS default and ESM module formats
      return mod?.default ?? mod;
    } catch {
      return null;
    }
  }

  async getItem(key: string): Promise<string | null> {
    // SQLite is the durable source of truth on native devices.
    const durableValue = await getOfflineStorageValue(key);
    if (durableValue !== null) return durableValue;

    // Migrate an existing AsyncStorage queue on first read after this upgrade.
    const AsyncStorage = this.getAsyncStorage();
    if (AsyncStorage) {
      try {
        const legacyValue = await AsyncStorage.getItem(key);
        if (legacyValue !== null) {
          await setOfflineStorageValue(key, legacyValue);
          return legacyValue;
        }
      } catch {}
    }

    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const legacyValue = window.localStorage.getItem(key);
        if (legacyValue !== null) {
          await setOfflineStorageValue(key, legacyValue);
          return legacyValue;
        }
      }
    } catch {}

    return this.memoryCache.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    if (await setOfflineStorageValue(key, value)) return;

    const AsyncStorage = this.getAsyncStorage();
    if (AsyncStorage) {
      try {
        await AsyncStorage.setItem(key, value);
        return;
      } catch {}
    }

    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(key, value);
        return;
      }
    } catch {}

    // Last-resort fallback only; native queue writes should normally reach SQLite.
    this.memoryCache.set(key, value);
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
  private static autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private static appStateSubscription: { remove: () => void } | null = null;

  // Serialize local queue mutations so concurrent reader callbacks cannot overwrite
  // one another or race with the post-sync removal of acknowledged records.
  private static queueMutation: Promise<void> = Promise.resolve();

  private static async withQueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.queueMutation;
    let release!: () => void;
    this.queueMutation = new Promise<void>((resolve) => {
      release = resolve;
    });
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
    this.autoSyncTimer = setInterval(syncWhenActive, 30_000);
    syncWhenActive();
  }

  static stopAutoSync(): void {
    if (this.autoSyncTimer) clearInterval(this.autoSyncTimer);
    this.autoSyncTimer = null;
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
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
    const payload = await this.withQueueMutation(async () => {
      const queue = await this.getQueue();

      // Suppress duplicate completion callbacks, but allow genuine rereading sessions.
      const recentDuplicate = queue.find((item) =>
        item.contentId === params.contentId
        && Date.now() - new Date(item.completedAt).getTime() < 30_000
      );
      if (recentDuplicate) return recentDuplicate;

      const nextPayload: ReadingLogPayload = {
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
      };

      queue.push(nextPayload);
      await storage.setItem(STORAGE_KEY, JSON.stringify(queue));
      console.log(`[ReadingTracker] Logged offline event for ${params.contentId}. Queue size: ${queue.length}`);
      return nextPayload;
    });

    // Trigger immediate background sync if network is active.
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
      return { synced: 0, remaining: (await this.getQueue()).length };
    }

    const queue = await this.getQueue();
    if (queue.length === 0) return { synced: 0, remaining: 0 };

    this.isSyncing = true;
    const apiUrl = (options?.apiUrl ?? process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
    const processedIds = new Set<string>();
    let processedCount = 0;

    try {
      // Token lookup belongs inside the guarded section so a session-store
      // failure cannot leave the global sync lock permanently enabled.
      const token = options?.authToken ?? (await getMobileAuthToken()) ?? (await storage.getItem("@daily_love_mobile_token")) ?? null;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (token) headers["Authorization"] = `Bearer ${token}`;

      // Both API runtimes enforce a bounded 100-record batch.
      for (let offset = 0; offset < queue.length; offset += 100) {
        const batch = queue.slice(offset, offset + 100);
        const response = await fetch(`${apiUrl}/api/tracking/sync`, {
          method: "POST",
          headers,
          body: JSON.stringify({ logs: batch }),
        });
        if (!response.ok) throw new Error(`Sync HTTP ${response.status} after ${processedCount} records`);
        await response.json();
        for (const item of batch) processedIds.add(item.clientLogId);
        processedCount += batch.length;
      }

      const remaining = await this.withQueueMutation(async () => {
        const currentQueue = await this.getQueue();
        const nextQueue = currentQueue.filter((item) => !processedIds.has(item.clientLogId));
        await storage.setItem(STORAGE_KEY, JSON.stringify(nextQueue));
        return nextQueue;
      });
      console.log(`[ReadingTracker] Sync succeeded! Processed ${processedCount} records.`);
      return { synced: processedCount, remaining: remaining.length };
    } catch (err) {
      // Preserve unsent batches for retry, but remove batches already accepted.
      const remaining = await this.withQueueMutation(async () => {
        const currentQueue = await this.getQueue();
        const nextQueue = currentQueue.filter((item) => !processedIds.has(item.clientLogId));
        await storage.setItem(STORAGE_KEY, JSON.stringify(nextQueue));
        return nextQueue;
      });
      console.warn("[ReadingTracker] Partial/offline sync; remaining records will retry:", err);
      return { synced: processedCount, remaining: remaining.length };
    } finally {
      this.isSyncing = false;
    }
  }
}
