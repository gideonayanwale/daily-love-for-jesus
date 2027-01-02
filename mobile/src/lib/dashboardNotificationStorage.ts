import NetInfo from '@react-native-community/netinfo';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import {
  enqueueOfflineMutation,
  getOfflineMutations,
  recordOfflineMutationFailure,
  removeOfflineMutations,
} from './offlineStore';
import { getDurableValue, setDurableValue } from './durableStorage';
import { getMobileSessionContext } from './supabase';

const RESOURCE = 'mobile_notification_mark_read';

function apiBaseUrl(): string {
  if (process.env.EXPO_PUBLIC_API_URL) return process.env.EXPO_PUBLIC_API_URL.replace(/\/$/, '');
  return Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000';
}
const CACHE_PREFIX = '@daily_love_private_cache:';
let syncing = false;
let appSubscription: { remove: () => void } | null = null;
let networkSubscription: (() => void) | null = null;
let retryTimer: ReturnType<typeof setInterval> | null = null;

async function markCachedNotificationRead(userId: string, notificationId: number): Promise<void> {
  const key = CACHE_PREFIX + userId + ':/api/mobile/notifications';
  const raw = await getDurableValue(key);
  if (!raw) return;

  try {
    const summary = JSON.parse(raw) as {
      items?: Array<{ id: number; isRead: boolean }>;
      unreadCount?: number;
      [key: string]: unknown;
    };
    const items = Array.isArray(summary.items) ? summary.items : [];
    const item = items.find((entry) => entry.id === notificationId);
    if (!item || item.isRead) return;
    await setDurableValue(key, JSON.stringify({
      ...summary,
      items: items.map((entry) => entry.id === notificationId ? { ...entry, isRead: true } : entry),
      unreadCount: Math.max(0, Number(summary.unreadCount ?? 0) - 1),
    }));
  } catch {
    // A malformed local cache must not block the durable queue write.
  }
}

/**
 * Account-database notification writes use their own authenticated endpoint.
 * The captured session is checked before each request; a sign-out/account switch
 * cannot cause one user's queued notification state to be sent as another user.
 */
export async function queueDashboardNotificationRead(notificationId: number): Promise<void> {
  if (!Number.isSafeInteger(notificationId) || notificationId <= 0) {
    throw new Error('A valid notification ID is required.');
  }
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in to update notifications.');

  await markCachedNotificationRead(session.userId, notificationId);
  const pending = await getOfflineMutations(session.userId, 500, [RESOURCE], true);
  const alreadyQueued = pending.some((item) => Number(item.payload.notificationId) === notificationId);
  if (!alreadyQueued) {
    await enqueueOfflineMutation(
      'dashread_' + notificationId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      session.userId,
      RESOURCE,
      'upsert',
      { user_id: session.userId, notificationId },
    );
  }
  void syncDashboardNotificationReads().catch(() => undefined);
}

export async function syncDashboardNotificationReads(): Promise<{ synced: number; remaining: number }> {
  const session = await getMobileSessionContext();
  if (!session) return { synced: 0, remaining: 0 };
  const network = await NetInfo.fetch();
  const getPendingCount = async () =>
    (await getOfflineMutations(session.userId, 500, [RESOURCE], true)).length;

  if (!network.isConnected || network.isInternetReachable === false) {
    return { synced: 0, remaining: await getPendingCount() };
  }
  if (syncing) return { synced: 0, remaining: await getPendingCount() };

  syncing = true;
  const acknowledged: string[] = [];
  try {
    const pending = await getOfflineMutations(session.userId, 100, [RESOURCE]);
    for (const mutation of pending) {
      if (mutation.payload.user_id !== session.userId) {
        await recordOfflineMutationFailure(mutation.id, 'Stored account ownership does not match the active session.');
        break;
      }
      const currentSession = await getMobileSessionContext();
      if (!currentSession || currentSession.userId !== session.userId) break;

      const notificationId = Number(mutation.payload.notificationId);
      if (!Number.isSafeInteger(notificationId) || notificationId <= 0) {
        await recordOfflineMutationFailure(mutation.id, 'Queued notification ID is invalid.');
        break;
      }

      try {
        const response = await fetch(
          apiBaseUrl() + '/api/mobile/notifications/' + notificationId + '/read',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              Authorization: 'Bearer ' + session.accessToken,
            },
            body: JSON.stringify({}),
          },
        );
        if (!response.ok) {
          throw new Error('Dashboard notification sync HTTP ' + response.status);
        }
        await response.json().catch(() => null);
        acknowledged.push(mutation.id);
      } catch (error) {
        await recordOfflineMutationFailure(
          mutation.id,
          error instanceof Error ? error.message : 'Dashboard notification sync failed.',
        );
        break;
      }
    }

    await removeOfflineMutations(acknowledged);
    return { synced: acknowledged.length, remaining: await getPendingCount() };
  } finally {
    syncing = false;
  }
}

export function startDashboardNotificationAutoSync(): void {
  if (retryTimer) return;
  const syncWhenActive = (state: AppStateStatus = AppState.currentState) => {
    if (state === 'active') void syncDashboardNotificationReads().catch(() => undefined);
  };
  appSubscription = AppState.addEventListener('change', syncWhenActive);
  networkSubscription = NetInfo.addEventListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) syncWhenActive();
  });
  retryTimer = setInterval(() => syncWhenActive(), 60_000);
  syncWhenActive();
}

export function stopDashboardNotificationAutoSync(): void {
  if (retryTimer) clearInterval(retryTimer);
  retryTimer = null;
  appSubscription?.remove();
  appSubscription = null;
  networkSubscription?.();
  networkSubscription = null;
}
