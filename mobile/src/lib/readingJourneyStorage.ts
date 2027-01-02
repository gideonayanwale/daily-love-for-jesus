import NetInfo from '@react-native-community/netinfo';
import { AppState, type AppStateStatus } from 'react-native';
import * as Crypto from 'expo-crypto';
import {
  enqueueOfflineMutation,
  getOfflineMutationCount,
  getOfflineMutations,
  recordOfflineMutationFailure,
  removeOfflineMutations,
} from './offlineStore';
import { getMobileSessionContext } from './supabase';
import { getApiBaseUrl, mobileReadingJourneyApi } from './api-client';

type JourneyResource =
  | 'reading_journey_start'
  | 'reading_journey_pause'
  | 'reading_journey_resume'
  | 'reading_journey_complete';

const JOURNEY_RESOURCES: JourneyResource[] = [
  'reading_journey_start',
  'reading_journey_pause',
  'reading_journey_resume',
  'reading_journey_complete',
];

export type ReadingJourneySnapshot = {
  catalog: any[];
  active: any | null;
  analytics: any | null;
  pendingSyncCount: number;
  offline: boolean;
};

let journeySyncing = false;
let networkSubscription: (() => void) | null = null;
let appSubscription: { remove: () => void } | null = null;
let retryTimer: ReturnType<typeof setInterval> | null = null;

function newId(): string {
  return Crypto.randomUUID();
}

async function queueJourneyMutation(
  resource: JourneyResource,
  payload: Record<string, unknown>,
  clientMutationId = newId(),
): Promise<string> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in to update your Reading Journey.');
  await enqueueOfflineMutation(
    clientMutationId,
    session.userId,
    resource,
    'upsert',
    { ...payload, user_id: session.userId },
  );
  return clientMutationId;
}

function overlayPending(
  snapshot: Omit<ReadingJourneySnapshot, 'pendingSyncCount' | 'offline'>,
  pending: Awaited<ReturnType<typeof getOfflineMutations>>,
): Omit<ReadingJourneySnapshot, 'pendingSyncCount' | 'offline'> {
  let active = snapshot.active ? { ...snapshot.active } : null;
  const catalog = snapshot.catalog ?? [];
  const pendingCompletedChapters: Array<{ bookNumber: number; chapter: number }> = [];

  for (const mutation of pending) {
    if (mutation.payload.user_id === undefined) continue;
    switch (mutation.resource as JourneyResource) {
      case 'reading_journey_start': {
        const planId = String(mutation.payload.planId ?? '');
        const plan = catalog.find((item) => item.id === planId);
        if (plan && (!active || mutation.createdAt >= String(active.startedAt ?? ''))) {
          active = {
            id: mutation.id,
            planId,
            planName: plan.name,
            slug: plan.slug,
            scope: plan.scope,
            durationDays: plan.durationDays,
            dayNumber: 1,
            completedDays: 0,
            days: [],
            status: 'active',
            startedAt: mutation.createdAt,
            pendingSync: true,
            pendingSchedule: true,
          };
        }
        break;
      }
      case 'reading_journey_pause':
        if (active) active = { ...active, status: 'paused', pendingSync: true };
        break;
      case 'reading_journey_resume':
        if (active) active = { ...active, status: 'active', pendingSync: true };
        break;
      case 'reading_journey_complete': {
        const bookNumber = Number(mutation.payload.bookNumber);
        const chapter = Number(mutation.payload.chapter);
        if (Number.isInteger(bookNumber) && Number.isInteger(chapter)) {
          pendingCompletedChapters.push({ bookNumber, chapter });
        }
        break;
      }
    }
  }

  if (active && pendingCompletedChapters.length) {
    active = { ...active, pendingCompletedChapters };
  }
  return { catalog, active, analytics: snapshot.analytics };
}

export async function loadReadingJourneySnapshot(): Promise<ReadingJourneySnapshot> {
  const session = await getMobileSessionContext();
  if (!session) {
    return { catalog: [], active: null, analytics: null, pendingSyncCount: 0, offline: true };
  }

  const network = await NetInfo.fetch();
  const [catalogResult, activeResult, analyticsResult, pending] = await Promise.all([
    mobileReadingJourneyApi.getCatalog().catch(() => null),
    mobileReadingJourneyApi.getActive().catch(() => null),
    mobileReadingJourneyApi.getAnalytics().catch(() => null),
    getOfflineMutations(session.userId, 200, JOURNEY_RESOURCES, true),
  ]);

  const snapshot = overlayPending(
    {
      catalog: catalogResult ?? [],
      active: activeResult ?? null,
      analytics: analyticsResult ?? null,
    },
    pending,
  );

  return {
    ...snapshot,
    pendingSyncCount: pending.length,
    offline: !network.isConnected || network.isInternetReachable === false
      || (!catalogResult && !activeResult && !analyticsResult),
  };
}

export async function syncReadingJourneyOutbox(): Promise<{ synced: number; remaining: number }> {
  const session = await getMobileSessionContext();
  if (!session) return { synced: 0, remaining: 0 };

  const network = await NetInfo.fetch();
  const getJourneyQueueCount = async () =>
    (await getOfflineMutations(session.userId, 500, JOURNEY_RESOURCES, true)).length;
  if (!network.isConnected || network.isInternetReachable === false) {
    return { synced: 0, remaining: await getJourneyQueueCount() };
  }

  if (journeySyncing) {
    return { synced: 0, remaining: await getJourneyQueueCount() };
  }

  journeySyncing = true;
  const acknowledged: string[] = [];
  try {
    const pending = await getOfflineMutations(session.userId, 100, JOURNEY_RESOURCES, true);
    for (const mutation of pending) {
      // Preserve user action order: a later journey mutation must not pass a deferred retry.
      if (mutation.nextAttemptAt && Date.parse(mutation.nextAttemptAt) > Date.now()) break;
      if (mutation.payload.user_id !== session.userId) {
        await recordOfflineMutationFailure(mutation.id, 'Stored account ownership does not match the active session.');
        break;
      }

      const currentSession = await getMobileSessionContext();
      if (!currentSession || currentSession.userId !== session.userId) break;

      let endpoint = '';
      let body: Record<string, unknown> = {};
      switch (mutation.resource as JourneyResource) {
        case 'reading_journey_start':
          endpoint = '/api/mobile/reading-journey/start';
          body = {
            planId: mutation.payload.planId,
            clientMutationId: mutation.id,
            startDate: mutation.payload.startDate,
          };
          break;
        case 'reading_journey_pause':
          endpoint = '/api/mobile/reading-journey/pause';
          break;
        case 'reading_journey_resume':
          endpoint = '/api/mobile/reading-journey/resume';
          break;
        case 'reading_journey_complete':
          endpoint = '/api/mobile/reading-journey/complete';
          body = {
            bookNumber: mutation.payload.bookNumber,
            chapter: mutation.payload.chapter,
          };
          break;
        default:
          continue;
      }

      try {
        const response = await fetch(getApiBaseUrl() + endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: 'Bearer ' + session.accessToken,
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          let message = 'Reading Journey sync HTTP ' + response.status;
          try {
            const result = await response.json() as { message?: string };
            message = result.message ?? message;
          } catch {
            // Keep the status-based error if the server response is not JSON.
          }
          throw new Error(message);
        }
        await response.json().catch(() => null);
        acknowledged.push(mutation.id);
      } catch (error) {
        await recordOfflineMutationFailure(
          mutation.id,
          error instanceof Error ? error.message : 'Reading Journey sync failed.',
        );
        // Pause/resume/start order matters; later actions must not overtake this one.
        break;
      }
    }

    await removeOfflineMutations(acknowledged);
    return {
      synced: acknowledged.length,
      remaining: await getJourneyQueueCount(),
    };
  } finally {
    journeySyncing = false;
  }
}

export async function queueReadingJourneyStart(planId: string): Promise<string> {
  const id = newId();
  await queueJourneyMutation('reading_journey_start', {
    planId,
    startDate: new Date().toISOString(),
  }, id);
  return id;
}

export async function queueReadingJourneyPause(): Promise<void> {
  await queueJourneyMutation('reading_journey_pause', {});
}

export async function queueReadingJourneyResume(): Promise<void> {
  await queueJourneyMutation('reading_journey_resume', {});
}

export async function queueReadingJourneyChapterComplete(
  bookNumber: number,
  chapter: number,
): Promise<void> {
  await queueJourneyMutation('reading_journey_complete', { bookNumber, chapter });
}

export function startReadingJourneyAutoSync(): void {
  if (retryTimer) return;
  const syncWhenActive = (state: AppStateStatus = AppState.currentState) => {
    if (state === 'active') void syncReadingJourneyOutbox().catch(() => undefined);
  };
  appSubscription = AppState.addEventListener('change', (state) => syncWhenActive(state));
  networkSubscription = NetInfo.addEventListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) syncWhenActive();
  });
  retryTimer = setInterval(() => syncWhenActive(), 60_000);
  syncWhenActive();
}

export function stopReadingJourneyAutoSync(): void {
  if (retryTimer) clearInterval(retryTimer);
  retryTimer = null;
  appSubscription?.remove();
  appSubscription = null;
  networkSubscription?.();
  networkSubscription = null;
}
