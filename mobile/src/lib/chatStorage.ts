/**
 * React Native / Expo Local Storage Cache & Offline Queue for Community Chat
 * Uses @react-native-async-storage/async-storage for zero-latency offline loading
 * and automatic server synchronization when online.
 */

import { getDurableValue, setDurableValue } from './durableStorage';
import { recordMobileActivity } from './activitySync';
import { getMobileSessionContext, getMobileUserId } from './supabase';

const STORAGE_PREFIX = '@daily_love_chat_cache_';
const OFFLINE_QUEUE_KEY = '@daily_love_chat_outgoing_queue';

export interface LocalChatMessage {
  id: number;
  channelType: string;
  communityId?: string | null;
  groupId?: number | null;
  senderId: string;
  receiverId?: string | null;
  content: string;
  mediaUrl?: string | null;
  isEncrypted?: boolean;
  isPinned: boolean;
  isKept?: boolean;
  isAnnouncement: boolean;
  expiresAt?: string | null;
  createdAt: string;
  senderName: string | null;
  senderAvatar: string | null;
  senderRole: string | null;
  decryptedContent?: string;
}

export interface QueuedOfflineMessage {
  tempId: string;
  channelType: string;
  communityId?: string;
  groupId?: number;
  receiverId?: string;
  content: string;
  mediaUrl?: string;
  isAnnouncement?: boolean;
  isEncrypted?: boolean;
  queuedAt: string;
  /** Local-only account owner; excluded from the server request payload. */
  ownerUserId?: string | null;
}

/**
 * Loads messages for a specific channel from mobile local storage
 */
function userChatCacheKey(userId: string, channelKey: string): string {
  return STORAGE_PREFIX + userId + '_' + channelKey;
}

export async function getMobileLocalChatMessages(channelKey: string): Promise<LocalChatMessage[]> {
  try {
    const userId = await getMobileUserId();
    if (!userId) return [];
    const raw = await getDurableValue(userChatCacheKey(userId, channelKey));
    if (raw) return JSON.parse(raw) as LocalChatMessage[];
  } catch (err) {
    console.warn('[mobileChatStorage] Failed to read cached messages:', err);
  }
  return [];
}

/**
 * Saves and merges messages into mobile local storage
 */
export async function saveMobileLocalChatMessages(
  channelKey: string,
  incomingMessages: LocalChatMessage[],
): Promise<void> {
  try {
    const userId = await getMobileUserId();
    if (!userId) return;
    const existing = await getMobileLocalChatMessages(channelKey);
    const messageMap = new Map<number, LocalChatMessage>();
    for (const message of existing) messageMap.set(message.id, message);
    for (const message of incomingMessages) messageMap.set(message.id, message);
    const merged = Array.from(messageMap.values()).sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    const encryptedOnly = merged.map(({ decryptedContent: _plain, ...message }) => message);
    await setDurableValue(userChatCacheKey(userId, channelKey), JSON.stringify(encryptedOnly));
  } catch (err) {
    console.warn('[mobileChatStorage] Failed to persist messages:', err);
  }
}

/**
 * Queues an outgoing message if user is offline or send fails
 */
export async function queueMobileOfflineMessage(
  msg: Omit<QueuedOfflineMessage, 'tempId' | 'queuedAt' | 'ownerUserId'> & { clientMessageId?: string },
): Promise<QueuedOfflineMessage> {
  const session = await getMobileSessionContext();
  if (!session) throw new Error('Sign in before queueing a community message.');
  const queuedItem: QueuedOfflineMessage = {
    ...msg,
    ownerUserId: session.userId,
    tempId: msg.clientMessageId ?? ('offline_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7)),
    queuedAt: new Date().toISOString(),
  };

  try {
    const currentQueue = await getMobileOfflineMessageQueue();
    if (!currentQueue.some((item) => item.tempId === queuedItem.tempId)) {
      currentQueue.push(queuedItem);
      await setDurableValue(OFFLINE_QUEUE_KEY, JSON.stringify(currentQueue));
    }
  } catch (err) {
    console.warn('[mobileChatStorage] Failed to queue offline message:', err);
    throw err;
  }

  void recordMobileActivity('chat.message_queued', {
    clientMessageId: queuedItem.tempId,
    channelType: queuedItem.channelType,
    groupId: queuedItem.groupId ?? null,
  }, session.userId);
  return queuedItem;
}

/**
 * Retrieves the list of pending offline messages from mobile storage
 */
export async function getMobileOfflineMessageQueue(): Promise<QueuedOfflineMessage[]> {
  try {
    const raw = await getDurableValue(OFFLINE_QUEUE_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch (err) {
    console.warn('[mobileChatStorage] Failed to get offline queue:', err);
  }
  return [];
}

/**
 * Synchronizes pending offline messages with server when internet is available
 */
export async function syncMobileOfflineMessages(
  senderFn: (payload: any) => Promise<any>,
): Promise<{ syncedCount: number; errors: number }> {
  const session = await getMobileSessionContext();
  if (!session) return { syncedCount: 0, errors: 0 };

  const initialQueue = await getMobileOfflineMessageQueue();
  const ownedQueue = initialQueue.filter((item) => item.ownerUserId === session.userId);
  if (ownedQueue.length === 0) return { syncedCount: 0, errors: 0 };

  let syncedCount = 0;
  let errors = 0;
  const acknowledgedIds = new Set<string>();

  for (const item of ownedQueue) {
    try {
      const currentSession = await getMobileSessionContext();
      if (!currentSession || currentSession.userId !== session.userId) {
        errors += ownedQueue.length - ownedQueue.indexOf(item);
        break;
      }
      await senderFn({
        accessToken: session.accessToken,
        clientMessageId: item.tempId,
        channelType: item.channelType,
        communityId: item.communityId,
        groupId: item.groupId,
        receiverId: item.receiverId,
        content: item.content,
        mediaUrl: item.mediaUrl,
        isAnnouncement: item.isAnnouncement,
        isEncrypted: item.isEncrypted,
      });
      acknowledgedIds.add(item.tempId);
      syncedCount++;
    } catch {
      errors++;
    }
  }

  if (acknowledgedIds.size) {
    try {
      // Merge against the latest queue so sends created during this flush are retained.
      const currentQueue = await getMobileOfflineMessageQueue();
      const remainingQueue = currentQueue.filter((item) => !acknowledgedIds.has(item.tempId));
      await setDurableValue(OFFLINE_QUEUE_KEY, JSON.stringify(remainingQueue));
    } catch (err) {
      console.warn('[mobileChatStorage] Failed to update queue after sync:', err);
    }
  }

  return { syncedCount, errors };
}
