import NetInfo from '@react-native-community/netinfo';
import { AppState, type AppStateStatus } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system';
import {
  enqueueOfflineMutation,
  getOfflineMutations,
  recordOfflineMutationFailure,
  removeOfflineMutations,
  updateOfflineMutationPayload,
} from './offlineStore';
import { recordMobileActivity } from './activitySync';
import { getMobileSessionContext } from './supabase';
import { getApiBaseUrl, mobileGatheringApi, type MobileAttachment, type MobileGatheringPost } from './api-client';

type GatheringThreadMutation = {
  user_id: string;
  boxId: string;
  title: string;
  body: string;
  attachments: MobileAttachment[];
  initialPostMutationId: string;
  localMediaIds: string[];
};

type GatheringPostMutation = {
  user_id: string;
  threadId: string;
  body: string;
  parentPostId?: string;
  attachments: MobileAttachment[];
  localMediaIds: string[];
};

type GatheringMediaMutation = {
  user_id: string;
  localUri: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  resourceType: 'video';
  uploadedAttachment?: MobileAttachment;
};

const MEDIA_DIRECTORY = FileSystem.documentDirectory
  ? FileSystem.documentDirectory + 'gathering-voice-notes/'
  : null;
const MAX_VOICE_NOTE_BYTES = 25 * 1024 * 1024;
const MAX_PENDING_VOICE_NOTES = 20;
const MAX_PENDING_VOICE_BYTES = 150 * 1024 * 1024;

let gatheringSyncing = false;
let networkSubscription: (() => void) | null = null;
let appSubscription: { remove: () => void } | null = null;
let retryTimer: ReturnType<typeof setInterval> | null = null;

export async function queueGatheringVoiceNote(sourceUri: string): Promise<{
  id: string;
  fileName: string;
  bytes: number;
}> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in before saving a voice note.');
  if (!MEDIA_DIRECTORY) throw new Error('Private device storage is unavailable.');

  const pending = await getOfflineMutations(session.userId, 200, ['gathering_media_upload'], true);
  if (pending.length >= MAX_PENDING_VOICE_NOTES) {
    throw new Error('There are already 20 voice notes waiting to upload. Send or remove older recordings first.');
  }
  const pendingBytes = pending.reduce((total, item) => total + Number(item.payload.bytes ?? 0), 0);

  const directoryInfo = await FileSystem.getInfoAsync(MEDIA_DIRECTORY);
  if (!directoryInfo.exists) {
    await FileSystem.makeDirectoryAsync(MEDIA_DIRECTORY, { intermediates: true });
  }

  const id = Crypto.randomUUID();
  const fileName = 'voice-note-' + id + '.m4a';
  const localUri = MEDIA_DIRECTORY + fileName;
  await FileSystem.copyAsync({ from: sourceUri, to: localUri });

  try {
    const info = await FileSystem.getInfoAsync(localUri);
    const bytes = 'size' in info && typeof info.size === 'number' ? info.size : 0;
    if (!info.exists || bytes <= 0) throw new Error('The recording file could not be saved.');
    if (bytes > MAX_VOICE_NOTE_BYTES) throw new Error('Each voice note must be 25 MB or smaller.');
    if (pendingBytes + bytes > MAX_PENDING_VOICE_BYTES) {
      throw new Error('Pending voice notes would exceed the 150 MB device queue limit.');
    }

    const payload: GatheringMediaMutation = {
      user_id: session.userId,
      localUri,
      fileName,
      mimeType: 'audio/m4a',
      bytes,
      resourceType: 'video',
    };
    await enqueueOfflineMutation(
      id,
      session.userId,
      'gathering_media_upload',
      'upsert',
      payload as unknown as Record<string, unknown>,
    );
    if (sourceUri !== localUri) {
      await FileSystem.deleteAsync(sourceUri, { idempotent: true }).catch(() => undefined);
    }
    return { id, fileName, bytes };
  } catch (error) {
    await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => undefined);
    throw error;
  }
}

export async function getUnattachedGatheringMedia(): Promise<Array<{ id: string; fileName: string; bytes: number }>> {
  const session = await getMobileSessionContext();
  if (!session) return [];
  const pending = await getOfflineMutations(
    session.userId,
    200,
    ['gathering_media_upload', 'gathering_threads', 'gathering_posts'],
    true,
  );
  const referenced = new Set<string>();
  for (const item of pending) {
    if (item.resource !== 'gathering_threads' && item.resource !== 'gathering_posts') continue;
    const ids = Array.isArray(item.payload.localMediaIds) ? item.payload.localMediaIds : [];
    for (const id of ids) if (typeof id === 'string') referenced.add(id);
  }
  return pending
    .filter((item) => item.resource === 'gathering_media_upload' && !referenced.has(item.id))
    .map((item) => ({
      id: item.id,
      fileName: String(item.payload.fileName ?? 'voice note'),
      bytes: Number(item.payload.bytes ?? 0),
    }));
}

export async function discardUnattachedGatheringVoiceNote(mediaId: string): Promise<void> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in to manage saved voice notes.');
  const pending = await getOfflineMutations(
    session.userId,
    200,
    ['gathering_media_upload', 'gathering_threads', 'gathering_posts'],
    true,
  );
  const media = pending.find((item) => item.id === mediaId && item.resource === 'gathering_media_upload');
  if (!media) return;
  const referenced = pending.some((item) =>
    (item.resource === 'gathering_threads' || item.resource === 'gathering_posts')
      && Array.isArray(item.payload.localMediaIds)
      && item.payload.localMediaIds.includes(mediaId),
  );
  if (referenced) throw new Error('This voice note is attached to a pending post and cannot be removed separately.');
  await removeOfflineMutations([mediaId]);
  const localUri = String(media.payload.localUri ?? '');
  if (localUri) await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => undefined);
}

async function uploadQueuedGatheringMedia(
  mutation: Awaited<ReturnType<typeof getOfflineMutations>>[number],
  accessToken: string,
): Promise<MobileAttachment> {
  const payload = mutation.payload as unknown as GatheringMediaMutation;
  if (payload.uploadedAttachment) return payload.uploadedAttachment;

  const signatureResponse = await fetch(getApiBaseUrl() + '/api/mobile/gathering/uploads/signature', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: 'Bearer ' + accessToken,
    },
    body: JSON.stringify({ resourceType: payload.resourceType }),
  });
  if (!signatureResponse.ok) {
    throw new Error('Voice upload signature HTTP ' + signatureResponse.status);
  }
  const signed = await signatureResponse.json() as {
    uploadUrl: string;
    fields: Record<string, string | number | boolean>;
  };
  const form = new FormData();
  Object.entries(signed.fields).forEach(([key, value]) => form.append(key, String(value)));
  form.append('file', {
    uri: payload.localUri,
    name: payload.fileName,
    type: payload.mimeType,
  } as any);

  const response = await fetch(signed.uploadUrl, { method: 'POST', body: form });
  const asset = await response.json() as {
    secure_url?: string;
    public_id?: string;
    bytes?: number;
    format?: string;
    version?: number;
    error?: { message?: string };
  };
  if (!response.ok || !asset.secure_url || !asset.public_id) {
    throw new Error(asset.error?.message ?? 'Voice upload failed.');
  }

  const attachment: MobileAttachment = {
    url: asset.secure_url,
    publicId: asset.public_id,
    resourceType: 'video',
    mimeType: payload.mimeType,
    bytes: asset.bytes ?? payload.bytes,
    format: asset.format,
    version: asset.version,
  };
  await updateOfflineMutationPayload(mutation.id, {
    ...mutation.payload,
    uploadedAttachment: attachment,
  });
  return attachment;
}

export async function queueGatheringThread(input: {
  clientMutationId: string;
  initialPostMutationId: string;
  boxId: string;
  title: string;
  body: string;
  attachments?: MobileAttachment[];
  localMediaIds?: string[];
}): Promise<{ id: string; title: string; status: string; pendingSync: true }> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in before starting an anonymous discussion.');
  const payload: GatheringThreadMutation = {
    user_id: session.userId,
    boxId: input.boxId,
    title: input.title.trim(),
    body: input.body.trim(),
    attachments: input.attachments ?? [],
    initialPostMutationId: input.initialPostMutationId,
    localMediaIds: input.localMediaIds ?? [],
  };
  await enqueueOfflineMutation(
    input.clientMutationId,
    session.userId,
    'gathering_threads',
    'upsert',
    payload as unknown as Record<string, unknown>,
  );
  void recordMobileActivity('gathering.thread_queued', { threadId: input.clientMutationId }, session.userId);
  void syncGatheringOutbox().catch(() => undefined);
  return { id: input.clientMutationId, title: payload.title, status: 'open', pendingSync: true };
}

export async function queueGatheringPost(input: {
  clientMutationId: string;
  threadId: string;
  body: string;
  parentPostId?: string;
  attachments?: MobileAttachment[];
  localMediaIds?: string[];
}): Promise<MobileGatheringPost & { pendingSync: true; pendingMediaCount: number }> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in before posting to The Gathering.');
  const now = new Date().toISOString();
  const payload: GatheringPostMutation = {
    user_id: session.userId,
    threadId: input.threadId,
    body: input.body.trim(),
    parentPostId: input.parentPostId,
    attachments: input.attachments ?? [],
    localMediaIds: input.localMediaIds ?? [],
  };
  await enqueueOfflineMutation(
    input.clientMutationId,
    session.userId,
    'gathering_posts',
    'upsert',
    payload as unknown as Record<string, unknown>,
  );
  void recordMobileActivity('gathering.post_queued', { postId: input.clientMutationId, threadId: input.threadId }, session.userId);
  void syncGatheringOutbox().catch(() => undefined);
  return {
    id: input.clientMutationId,
    parentPostId: input.parentPostId ?? null,
    body: payload.body,
    attachments: payload.attachments,
    authorAlias: 'Pending sync',
    createdAt: now,
    status: 'pending',
    pendingSync: true,
    pendingMediaCount: payload.localMediaIds.length,
  };
}

export async function getPendingGatheringThreads(boxId: string): Promise<Array<{
  id: string;
  boxId: string;
  title: string;
  status: string;
  pendingSync: true;
}>> {
  const session = await getMobileSessionContext();
  if (!session) return [];
  const pending = await getOfflineMutations(session.userId, 100, ['gathering_threads', 'gathering_posts']);
  return pending
    .filter((item) => item.resource === 'gathering_threads' && item.payload.user_id === session.userId && item.payload.boxId === boxId)
    .map((item) => ({
      id: item.id,
      boxId,
      title: String(item.payload.title ?? 'Pending discussion'),
      status: 'open',
      pendingSync: true as const,
    }));
}

export async function getPendingGatheringPosts(threadId: string): Promise<Array<MobileGatheringPost & { pendingSync: true }>> {
  const session = await getMobileSessionContext();
  if (!session) return [];
  const pending = await getOfflineMutations(session.userId, 100, ['gathering_threads', 'gathering_posts'], true);
  const initialPosts = pending
    .filter((item) => item.resource === 'gathering_threads' && item.payload.user_id === session.userId && item.id === threadId)
    .filter((item) => Boolean(String(item.payload.body ?? '').trim()) || (Array.isArray(item.payload.attachments) && item.payload.attachments.length > 0))
    .map((item) => ({
      id: String(item.payload.initialPostMutationId ?? ('pending-initial-' + item.id)),
      parentPostId: null,
      body: String(item.payload.body ?? ''),
      attachments: Array.isArray(item.payload.attachments) ? item.payload.attachments as MobileAttachment[] : [],
      authorAlias: 'Pending sync',
      createdAt: item.createdAt,
      status: 'pending',
      pendingSync: true as const,
      pendingMediaCount: Array.isArray(item.payload.localMediaIds) ? item.payload.localMediaIds.length : 0,
    }));
  const replies = pending
    .filter((item) => item.resource === 'gathering_posts' && item.payload.user_id === session.userId && item.payload.threadId === threadId)
    .map((item) => ({
      id: item.id,
      parentPostId: typeof item.payload.parentPostId === 'string' ? item.payload.parentPostId : null,
      body: String(item.payload.body ?? ''),
      attachments: Array.isArray(item.payload.attachments) ? item.payload.attachments as MobileAttachment[] : [],
      authorAlias: 'Pending sync',
      createdAt: item.createdAt,
      status: 'pending',
      pendingSync: true as const,
      pendingMediaCount: Array.isArray(item.payload.localMediaIds) ? item.payload.localMediaIds.length : 0,
    }));
  return [...initialPosts, ...replies].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function syncGatheringOutbox(): Promise<{ synced: number; remaining: number }> {
  const session = await getMobileSessionContext();
  if (!session) return { synced: 0, remaining: 0 };
  const network = await NetInfo.fetch();
  const resources = ['gathering_media_upload', 'gathering_threads', 'gathering_posts'];
  const getPendingCount = async () =>
    (await getOfflineMutations(session.userId, 500, resources, true)).length;

  if (!network.isConnected || network.isInternetReachable === false) {
    return { synced: 0, remaining: await getPendingCount() };
  }
  if (gatheringSyncing) return { synced: 0, remaining: await getPendingCount() };

  gatheringSyncing = true;
  const acknowledged: string[] = [];
  const cleanupUris: string[] = [];
  try {
    const pending = await getOfflineMutations(session.userId, 100, resources, true);
    const now = Date.now();

    for (const mutation of pending) {
      if (mutation.nextAttemptAt && Date.parse(mutation.nextAttemptAt) > now) break;
      if (mutation.payload.user_id !== session.userId) {
        await recordOfflineMutationFailure(mutation.id, 'Stored account ownership does not match the active session.');
        break;
      }
      const currentSession = await getMobileSessionContext();
      if (!currentSession || currentSession.userId !== session.userId) break;

      // Media is only uploaded when a queued thread or reply references it.
      if (mutation.resource === 'gathering_media_upload') {
        continue;
      }
      if (mutation.resource !== 'gathering_threads' && mutation.resource !== 'gathering_posts') continue;

      const localMediaIds = Array.isArray(mutation.payload.localMediaIds)
        ? mutation.payload.localMediaIds.filter((id): id is string => typeof id === 'string')
        : [];
      const mediaAttachments: MobileAttachment[] = [];
      let mediaFailed = false;

      for (const mediaId of localMediaIds) {
        const mediaMutation = pending.find((item) =>
          item.id === mediaId && item.resource === 'gathering_media_upload',
        );
        if (!mediaMutation) {
          await recordOfflineMutationFailure(mutation.id, 'A queued voice note file is missing from the local media queue.');
          mediaFailed = true;
          break;
        }
        if (mediaMutation.nextAttemptAt && Date.parse(mediaMutation.nextAttemptAt) > Date.now()) {
          mediaFailed = true;
          break;
        }
        try {
          const attachment = await uploadQueuedGatheringMedia(mediaMutation, session.accessToken);
          mediaAttachments.push(attachment);
          cleanupUris.push(String(mediaMutation.payload.localUri ?? ''));
        } catch (error) {
          await recordOfflineMutationFailure(
            mediaMutation.id,
            error instanceof Error ? error.message : 'Voice upload failed.',
          );
          mediaFailed = true;
          break;
        }
      }
      if (mediaFailed) break;

      const attachments = [
        ...(Array.isArray(mutation.payload.attachments) ? mutation.payload.attachments as MobileAttachment[] : []),
        ...mediaAttachments,
      ];

      try {
        if (mutation.resource === 'gathering_threads') {
          const payload = mutation.payload as unknown as GatheringThreadMutation;
          await mobileGatheringApi.createThread(
            payload.boxId,
            payload.title,
            payload.body,
            attachments,
            mutation.id,
            payload.initialPostMutationId,
            session.accessToken,
          );
        } else {
          const payload = mutation.payload as unknown as GatheringPostMutation;
          await mobileGatheringApi.createPost(
            payload.threadId,
            payload.body,
            payload.parentPostId,
            attachments,
            mutation.id,
            session.accessToken,
          );
        }
        acknowledged.push(mutation.id, ...localMediaIds);
      } catch (error) {
        await recordOfflineMutationFailure(
          mutation.id,
          error instanceof Error ? error.message : 'Gathering sync failed.',
        );
        break;
      }
    }

    await removeOfflineMutations(acknowledged);
    await Promise.all(
      cleanupUris.filter(Boolean).map((uri) =>
        FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined),
      ),
    );
    return { synced: acknowledged.length, remaining: await getPendingCount() };
  } finally {
    gatheringSyncing = false;
  }
}

export function startGatheringAutoSync(): void {
  if (retryTimer) return;
  const syncWhenActive = (state: AppStateStatus = AppState.currentState) => {
    if (state === 'active') void syncGatheringOutbox().catch(() => undefined);
  };
  appSubscription = AppState.addEventListener('change', (state) => syncWhenActive(state));
  networkSubscription = NetInfo.addEventListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) syncWhenActive();
  });
  retryTimer = setInterval(() => syncWhenActive(), 60_000);
  syncWhenActive();
}

export function stopGatheringAutoSync(): void {
  if (retryTimer) clearInterval(retryTimer);
  retryTimer = null;
  appSubscription?.remove();
  appSubscription = null;
  networkSubscription?.();
  networkSubscription = null;
}
