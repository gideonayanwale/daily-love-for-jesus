import NetInfo from '@react-native-community/netinfo';
import { AppState, type AppStateStatus } from 'react-native';
import * as Crypto from 'expo-crypto';
import { getDurableValue, setDurableValue } from './durableStorage';
import {
  enqueueOfflineMutation,
  getOfflineMutationCount,
  getOfflineMutations,
  recordOfflineMutationFailure,
  removeOfflineMutations,
} from './offlineStore';
import { recordMobileActivity } from './activitySync';
import { createMobileUserClient, getMobileSessionContext } from './supabase';

export type PersonalStudyPlan = {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  start_date: string | null;
  target_date: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

export type PersonalStudyNote = {
  id: string;
  user_id: string;
  title: string;
  content: string;
  scripture_reference: string | null;
  tags: string[];
  is_pinned: boolean;
  created_at: string;
  updated_at: string;
};

export type PersonalStudyJotting = {
  id: string;
  user_id: string;
  content: string;
  created_at: string;
  updated_at: string;
};

export type PersonalStudySnapshot = {
  plans: PersonalStudyPlan[];
  notes: PersonalStudyNote[];
  jottings: PersonalStudyJotting[];
  pendingSyncCount: number;
  offline: boolean;
};

type StudyResource = 'personal_study_plans' | 'personal_study_notes' | 'personal_study_jottings';
type StudyState = Pick<PersonalStudySnapshot, 'plans' | 'notes' | 'jottings'>;

const CACHE_VERSION = 'v1';
let personalStudySyncing = false;
let personalStudyNetworkSubscription: (() => void) | null = null;
let personalStudyAppSubscription: { remove: () => void } | null = null;
let personalStudyRetryTimer: ReturnType<typeof setInterval> | null = null;

const resources: StudyResource[] = [
  'personal_study_plans',
  'personal_study_notes',
  'personal_study_jottings',
];

function newId(): string {
  return Crypto.randomUUID();
}

function cacheKey(userId: string, resource: StudyResource): string {
  return '@daily_love_private_cache:' + userId + ':study:' + CACHE_VERSION + ':' + resource;
}

function emptyState(): StudyState {
  return { plans: [], notes: [], jottings: [] };
}

async function readCachedState(userId: string): Promise<StudyState> {
  const entries = await Promise.all(resources.map((resource) => getDurableValue(cacheKey(userId, resource))));
  const read = <T>(raw: string | null): T[] => {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed as T[] : [];
    } catch {
      return [];
    }
  };
  return {
    plans: read<PersonalStudyPlan>(entries[0]),
    notes: read<PersonalStudyNote>(entries[1]),
    jottings: read<PersonalStudyJotting>(entries[2]),
  };
}

async function writeCachedState(userId: string, state: StudyState): Promise<void> {
  await Promise.all([
    setDurableValue(cacheKey(userId, 'personal_study_plans'), JSON.stringify(state.plans)),
    setDurableValue(cacheKey(userId, 'personal_study_notes'), JSON.stringify(state.notes)),
    setDurableValue(cacheKey(userId, 'personal_study_jottings'), JSON.stringify(state.jottings)),
  ]);
}

async function mutateCachedState(
  userId: string,
  update: (state: StudyState) => StudyState,
): Promise<StudyState> {
  const current = await readCachedState(userId);
  const next = update(current);
  await writeCachedState(userId, next);
  return next;
}

async function enqueueStudyMutation(
  userId: string,
  resource: StudyResource,
  operation: 'upsert' | 'delete',
  payload: Record<string, unknown>,
  activityType: string,
): Promise<void> {
  await enqueueOfflineMutation(newId(), userId, resource, operation, payload);
  void recordMobileActivity(activityType, { recordId: payload.id, resource }, userId);
  void syncPersonalStudyOutbox().catch(() => undefined);
}

/**
 * Study records live in the existing Supabase user database. The short-lived
 * client pins the access token captured when the queue is flushed, so a later
 * account switch cannot replay one user's private records under another user.
 */
export async function syncPersonalStudyOutbox(): Promise<{ synced: number; remaining: number }> {
  const session = await getMobileSessionContext();
  if (!session) return { synced: 0, remaining: 0 };
  const network = await NetInfo.fetch();
  if (!network.isConnected || network.isInternetReachable === false) {
    return { synced: 0, remaining: await getOfflineMutationCount(session.userId, resources) };
  }
  if (personalStudySyncing) {
    return { synced: 0, remaining: await getOfflineMutationCount(session.userId, resources) };
  }

  personalStudySyncing = true;
  const acknowledged: string[] = [];
  try {
    const pending = await getOfflineMutations(session.userId, 100, resources, true);
    if (!pending.length) return { synced: 0, remaining: 0 };

    const client = createMobileUserClient(session.accessToken);
    const supported = new Set<StudyResource>(resources);
    for (const mutation of pending) {
      // Never let a newer mutation overtake an earlier operation that is still in backoff.
      if (mutation.nextAttemptAt && Date.parse(mutation.nextAttemptAt) > Date.now()) break;
      // Other modules share the local queue but own their own sync handlers.
      if (!supported.has(mutation.resource as StudyResource)) continue;
      if (mutation.payload.user_id !== session.userId) {
        await recordOfflineMutationFailure(mutation.id, 'Stored account ownership does not match the active session.');
        break;
      }

      let error: { message: string } | null = null;
      if (mutation.operation === 'upsert') {
        const result = await client
          .from(mutation.resource)
          .upsert(mutation.payload, { onConflict: 'id' });
        error = result.error;
      } else {
        const result = await client
          .from(mutation.resource)
          .delete()
          .eq('id', String(mutation.payload.id ?? ''))
          .eq('user_id', session.userId);
        error = result.error;
      }

      if (error) {
        await recordOfflineMutationFailure(mutation.id, error.message);
        break;
      }
      acknowledged.push(mutation.id);
    }

    await removeOfflineMutations(acknowledged);
    return {
      synced: acknowledged.length,
      remaining: await getOfflineMutationCount(session.userId, resources),
    };
  } finally {
    personalStudySyncing = false;
  }
}

export async function getCachedPersonalStudySpace(): Promise<PersonalStudySnapshot> {
  const session = await getMobileSessionContext();
  if (!session) return { ...emptyState(), pendingSyncCount: 0, offline: true };
  const [cached, network, pendingSyncCount] = await Promise.all([
    readCachedState(session.userId),
    NetInfo.fetch(),
    getOfflineMutationCount(session.userId, resources),
  ]);
  return {
    ...cached,
    pendingSyncCount,
    offline: !network.isConnected || network.isInternetReachable === false,
  };
}

export async function refreshPersonalStudySpace(): Promise<PersonalStudySnapshot> {
  const session = await getMobileSessionContext();
  if (!session) {
    return { ...emptyState(), pendingSyncCount: 0, offline: true };
  }

  const cached = await readCachedState(session.userId);
  const network = await NetInfo.fetch();
  if (!network.isConnected || network.isInternetReachable === false) {
    return {
      ...cached,
      pendingSyncCount: await getOfflineMutationCount(session.userId, resources),
      offline: true,
    };
  }

  const client = createMobileUserClient(session.accessToken);
  const [plans, notes, jottings] = await Promise.all([
    client.from('personal_study_plans')
      .select('id,user_id,title,description,start_date,target_date,status,created_at,updated_at')
      .eq('user_id', session.userId)
      .order('updated_at', { ascending: false }),
    client.from('personal_study_notes')
      .select('id,user_id,title,content,scripture_reference,tags,is_pinned,created_at,updated_at')
      .eq('user_id', session.userId)
      .order('updated_at', { ascending: false }),
    client.from('personal_study_jottings')
      .select('id,user_id,content,created_at,updated_at')
      .eq('user_id', session.userId)
      .order('created_at', { ascending: false })
      .limit(100),
  ]);

  const firstError = plans.error ?? notes.error ?? jottings.error;
  if (firstError) {
    return {
      ...cached,
      pendingSyncCount: await getOfflineMutationCount(session.userId, resources),
      offline: true,
    };
  }

  const remoteState: StudyState = {
    plans: plans.data ?? [],
    notes: notes.data ?? [],
    jottings: jottings.data ?? [],
  };
  const pending = await getOfflineMutations(session.userId, 100, resources, true);
  const visibleState = pending.reduce((state, mutation) => {
    const field = mutation.resource === 'personal_study_plans'
      ? 'plans'
      : mutation.resource === 'personal_study_notes'
        ? 'notes'
        : mutation.resource === 'personal_study_jottings'
          ? 'jottings'
          : null;
    if (!field || mutation.payload.user_id !== session.userId) return state;
    const id = String(mutation.payload.id ?? '');
    if (mutation.operation === 'delete') {
      return { ...state, [field]: state[field].filter((item: any) => item.id !== id) };
    }
    const list = state[field] as Array<{ id: string }>;
    return { ...state, [field]: [mutation.payload, ...list.filter((item) => item.id !== id)] };
  }, remoteState);
  await writeCachedState(session.userId, visibleState);
  await syncPersonalStudyOutbox().catch(() => undefined);
  return {
    ...visibleState,
    pendingSyncCount: await getOfflineMutationCount(session.userId, resources),
    offline: false,
  };
}

export async function createPersonalStudyPlan(input: {
  title: string;
  description?: string;
  startDate?: string;
  targetDate?: string;
}): Promise<void> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in to save a personal study plan.');
  const now = new Date().toISOString();
  const plan: PersonalStudyPlan = {
    id: newId(),
    user_id: session.userId,
    title: input.title.trim(),
    description: input.description?.trim() || null,
    start_date: input.startDate || null,
    target_date: input.targetDate || null,
    status: 'active',
    created_at: now,
    updated_at: now,
  };
  await mutateCachedState(session.userId, (state) => ({
    ...state,
    plans: [plan, ...state.plans],
  }));
  await enqueueStudyMutation(session.userId, 'personal_study_plans', 'upsert', plan, 'study.plan.created');
}

export async function setPersonalStudyPlanStatus(
  planId: string,
  status: 'active' | 'completed',
): Promise<void> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in to update a personal study plan.');
  const state = await readCachedState(session.userId);
  const current = state.plans.find((item) => item.id === planId);
  if (!current) throw new Error('Study plan is not available in this device cache.');
  const updated = { ...current, status, updated_at: new Date().toISOString() };
  await mutateCachedState(session.userId, (value) => ({
    ...value,
    plans: value.plans.map((item) => item.id === planId ? updated : item),
  }));
  await enqueueStudyMutation(session.userId, 'personal_study_plans', 'upsert', updated, 'study.plan.updated');
}

export async function savePersonalStudyNote(input: {
  id?: string;
  title: string;
  content: string;
  scriptureReference?: string;
}): Promise<void> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in to save personal study notes.');
  const state = await readCachedState(session.userId);
  const current = input.id ? state.notes.find((note) => note.id === input.id) : undefined;
  const now = new Date().toISOString();
  const note: PersonalStudyNote = {
    id: input.id ?? newId(),
    user_id: session.userId,
    title: input.title.trim() || 'Untitled note',
    content: input.content.trim(),
    scripture_reference: input.scriptureReference?.trim() || null,
    tags: current?.tags ?? [],
    is_pinned: current?.is_pinned ?? false,
    created_at: current?.created_at ?? now,
    updated_at: now,
  };
  await mutateCachedState(session.userId, (value) => ({
    ...value,
    notes: [note, ...value.notes.filter((item) => item.id !== note.id)],
  }));
  await enqueueStudyMutation(session.userId, 'personal_study_notes', 'upsert', note, current ? 'study.note.updated' : 'study.note.created');
}

export async function createPersonalStudyJotting(content: string): Promise<void> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in to save a study jotting.');
  const now = new Date().toISOString();
  const jotting: PersonalStudyJotting = {
    id: newId(),
    user_id: session.userId,
    content: content.trim(),
    created_at: now,
    updated_at: now,
  };
  await mutateCachedState(session.userId, (state) => ({
    ...state,
    jottings: [jotting, ...state.jottings].slice(0, 100),
  }));
  await enqueueStudyMutation(session.userId, 'personal_study_jottings', 'upsert', jotting, 'study.jotting.created');
}

export async function deletePersonalStudyRecord(
  resource: StudyResource,
  recordId: string,
): Promise<void> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in to delete a personal study record.');
  await mutateCachedState(session.userId, (state) => ({
    plans: resource === 'personal_study_plans' ? state.plans.filter((item) => item.id !== recordId) : state.plans,
    notes: resource === 'personal_study_notes' ? state.notes.filter((item) => item.id !== recordId) : state.notes,
    jottings: resource === 'personal_study_jottings' ? state.jottings.filter((item) => item.id !== recordId) : state.jottings,
  }));
  await enqueueStudyMutation(
    session.userId,
    resource,
    'delete',
    { id: recordId, user_id: session.userId },
    'study.record.deleted',
  );
}


export function startPersonalStudyAutoSync(): void {
  if (personalStudyRetryTimer) return;
  const syncWhenActive = (state = 'active') => {
    if (state === 'active') void syncPersonalStudyOutbox().catch(() => undefined);
  };
  // Lazy imports avoid making background task registration depend on screen startup.
  personalStudyAppSubscription = AppState.addEventListener(
    'change',
    (state: AppStateStatus) => syncWhenActive(state),
  );
  personalStudyNetworkSubscription = NetInfo.addEventListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) syncWhenActive();
  });
  personalStudyRetryTimer = setInterval(() => syncWhenActive(), 60_000);
  syncWhenActive();
}

export function stopPersonalStudyAutoSync(): void {
  if (personalStudyRetryTimer) clearInterval(personalStudyRetryTimer);
  personalStudyRetryTimer = null;
  personalStudyAppSubscription?.remove();
  personalStudyAppSubscription = null;
  personalStudyNetworkSubscription?.();
  personalStudyNetworkSubscription = null;
}
