import { AppState, Platform, type AppStateStatus } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { getMobileSessionContext } from './supabase';
import {
  enqueueOfflineEvent,
  getOfflineEvents,
  getOfflineQueueCount,
  recordOfflineEventFailure,
  removeOfflineEvents,
} from './offlineStore';

let syncing = false;
let appStateSubscription: { remove: () => void } | null = null;
let networkSubscription: (() => void) | null = null;
let retryTimer: ReturnType<typeof setInterval> | null = null;

function apiBaseUrl(): string {
  if (process.env.EXPO_PUBLIC_API_URL) return process.env.EXPO_PUBLIC_API_URL.replace(/\/$/, '');
  return Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000';
}

export async function recordMobileActivity(
  eventType: string,
  payload: Record<string, unknown> = {},
  expectedOwnerUserId?: string,
): Promise<string> {
  try {
    const session = await getMobileSessionContext();
    // Do not attribute anonymous actions or another account's action to a new session.
    if (!session || (expectedOwnerUserId && session.userId !== expectedOwnerUserId)) return '';
    const eventId = 'evt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 12);
    await enqueueOfflineEvent(eventType, payload, eventId, session.userId);
    void syncPendingMobileActivities().catch(() => undefined);
    return eventId;
  } catch (error) {
    // Audit logging must never block the underlying screen or user action.
    console.warn('[mobile-activity] Could not persist an activity event:', error);
    return '';
  }
}

/**
 * Sends a bounded batch and removes only IDs explicitly acknowledged by the
 * authenticated server. Any timeout, rejection or omitted ID stays in SQLite.
 */
export async function syncPendingMobileActivities(): Promise<{ synced: number; remaining: number }> {
  const session = await getMobileSessionContext();
  if (!session) return { synced: 0, remaining: 0 };
  if (syncing) return { synced: 0, remaining: await getOfflineQueueCount(session.userId) };
  syncing = true;
  let events: Awaited<ReturnType<typeof getOfflineEvents>> = [];
  let synced = 0;
  try {
    const network = await NetInfo.fetch();
    if (!network.isConnected || network.isInternetReachable === false) {
      return { synced: 0, remaining: await getOfflineQueueCount(session.userId) };
    }
    events = await getOfflineEvents(session.userId, 50);
    if (!events.length) return { synced: 0, remaining: await getOfflineQueueCount(session.userId) };

    const response = await fetch(apiBaseUrl() + '/api/tracking/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: 'Bearer ' + session.accessToken,
      },
      body: JSON.stringify({
        events: events.map((event) => ({
          clientEventId: event.id,
          eventType: event.eventType,
          payload: event.payload,
          occurredAt: event.createdAt,
        })),
      }),
    });
    if (!response.ok) throw new Error('Activity sync HTTP ' + response.status);
    const result = await response.json() as { acknowledgedEventIds?: unknown };
    const acknowledged = Array.isArray(result.acknowledgedEventIds)
      ? new Set(result.acknowledgedEventIds.filter((id): id is string => typeof id === 'string'))
      : new Set<string>();
    const acknowledgedIds = events.filter((event) => acknowledged.has(event.id)).map((event) => event.id);
    await removeOfflineEvents(acknowledgedIds);
    synced = acknowledgedIds.length;
    for (const event of events) {
      if (!acknowledged.has(event.id)) {
        await recordOfflineEventFailure(event.id, 'Server did not acknowledge this event.');
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown activity sync failure';
    for (const event of events) await recordOfflineEventFailure(event.id, message);
  } finally {
    syncing = false;
  }
  return { synced, remaining: await getOfflineQueueCount(session.userId) };
}

export function startMobileActivitySync(): void {
  if (retryTimer) return;
  const syncWhenActive = (state: AppStateStatus = AppState.currentState) => {
    if (state === 'active') void syncPendingMobileActivities().catch(() => undefined);
  };
  appStateSubscription = AppState.addEventListener('change', (state) => syncWhenActive(state));
  networkSubscription = NetInfo.addEventListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) syncWhenActive();
  });
  retryTimer = setInterval(() => syncWhenActive(), 45_000);
  syncWhenActive();
}

export function stopMobileActivitySync(): void {
  if (retryTimer) clearInterval(retryTimer);
  retryTimer = null;
  appStateSubscription?.remove();
  appStateSubscription = null;
  networkSubscription?.();
  networkSubscription = null;
}
