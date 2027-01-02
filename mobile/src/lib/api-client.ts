// ==============================================================================
// Daily Love For Jesus - Mobile API Client
// Connected to NestJS Backend (REST & OpenAPI Endpoints)
// ==============================================================================

import { Platform } from 'react-native';
import { getDurableValue, setDurableValue } from './durableStorage';
import { cacheDevotional, getCachedContent, getCachedDevotionalList, getLatestCachedDevotional } from './offlineStore';
import { getMobileAuthToken, getMobileSessionContext } from './supabase';
import { queueDashboardNotificationRead } from './dashboardNotificationStorage';
import { recordMobileActivity } from './activitySync';

// Auto-resolve API base URL based on platform & environment
export function getApiBaseUrl(): string {
  if (process.env.EXPO_PUBLIC_API_URL) {
    return process.env.EXPO_PUBLIC_API_URL.replace(/\/$/, '');
  }

  // Android emulator maps 10.0.2.2 to host machine's localhost
  if (Platform.OS === 'android') {
    return 'http://10.0.2.2:4000';
  }

  // iOS simulator, web, or desktop default
  return 'http://localhost:4000';
}

const BASE_URL = getApiBaseUrl();

// ── Generic Fetch Helper ─────────────────────────────────────────────────────
const PUBLIC_CACHE_PREFIX = '@daily_love_public_cache:';
const PRIVATE_CACHE_PREFIX = '@daily_love_private_cache:';

function isPublicContentEndpoint(endpoint: string): boolean {
  return /^\/api\/(devotionals|hymns|bible)(\/|\?|$)/.test(endpoint);
}

function isPrivateOfflineReadableEndpoint(endpoint: string): boolean {
  return [
    /^\/api\/community\/my-groups$/,
    /^\/api\/community\/groups\/\d+$/,
    /^\/api\/dashboard\/roster\?groupId=\d+$/,
    /^\/api\/dashboard\/reports\/weekly\?groupId=\d+$/,
    /^\/api\/announcements(?:\?.*)?$/,
    /^\/api\/notifications$/,
    /^\/api\/mobile\/notifications$/,
    /^\/api\/mobile\/reading-journey\/catalog$/,
    /^\/api\/mobile\/reading-journey\/active$/,
    /^\/api\/mobile\/reading-journey\/analytics$/,
    /^\/api\/mobile\/gathering\/eligibility$/,
    /^\/api\/mobile\/gathering\/boxes$/,
    /^\/api\/mobile\/gathering\/boxes\/[^/?]+\/threads$/,
    /^\/api\/mobile\/gathering\/threads\/[^/?]+\/posts$/,
  ].some((pattern) => pattern.test(endpoint));
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const shouldCachePublic = method === 'GET' && isPublicContentEndpoint(endpoint);
  const shouldCachePrivate = method === 'GET' && isPrivateOfflineReadableEndpoint(endpoint);
  const sessionContext = shouldCachePrivate ? await getMobileSessionContext() : null;
  const userId = sessionContext?.userId ?? null;
  const cacheKey = shouldCachePublic
    ? PUBLIC_CACHE_PREFIX + endpoint
    : userId
      ? PRIVATE_CACHE_PREFIX + userId + ':' + endpoint
      : '';
  const shouldCache = shouldCachePublic || (shouldCachePrivate && Boolean(userId));
  let cached: T | null = null;

  if (shouldCache && cacheKey) {
    try {
      const raw = await getDurableValue(cacheKey);
      if (raw) cached = JSON.parse(raw) as T;
    } catch {
      // A cache read failure must not prevent an online request.
    }
  }

  const url = `${BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

  try {
    const token = sessionContext ? sessionContext.accessToken : (shouldCachePrivate ? null : await getMobileAuthToken());
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers as Record<string, string> || {}),
    };

    const isAuditedMutation = method !== 'GET'
      && !/^\/api\/(auth|tracking\/events|tracking\/sync)(\/|\?|$)/.test(endpoint)
      && endpoint.split('?')[0] !== '/api/chat/messages';
    if (isAuditedMutation) {
      const route = endpoint.split('?')[0]
        .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '/:id')
        .replace(/\/\d+(?=\/|$)/g, '/:id');
      await recordMobileActivity('api.mutation_attempted', { method, route }).catch(() => undefined);
    }

    const response = await fetch(url, { ...options, headers });
    if (!response.ok) {
      let errorDetail = `HTTP ${response.status} ${response.statusText}`;
      try {
        const errJson = await response.json();
        errorDetail = errJson.message || errJson.error || errorDetail;
      } catch {
        // Ignore a non-JSON error body.
      }
      throw new Error(errorDetail);
    }

    const data = await response.json() as T;
    if (method !== 'GET' && !/^\/api\/(auth|tracking\/events)(\/|\?|$)/.test(endpoint)) {
      const route = endpoint.split('?')[0]
        .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '/:id')
        .replace(/\/\d+(?=\/|$)/g, '/:id');
      if (route !== '/api/chat/messages') {
        void recordMobileActivity('api.mutation_succeeded', { method, route }).catch(() => undefined);
      }
    }
    if (shouldCache) {
      try {
        await setDurableValue(cacheKey, JSON.stringify(data));
      } catch (error) {
        console.warn('[mobile-api] Could not cache response locally:', error);
      }
    }
    return data;
  } catch (error) {
    if (shouldCache && cached !== null) {
      console.info(`[mobile-api] Serving cached content for ${endpoint}`);
      return cached;
    }
    throw error;
  }
}

// ── Devotionals API ──────────────────────────────────────────────────────────
export interface MobileDevotional {
  id: number;
  title: string;
  scripture?: string | null;
  scriptureText?: string | null;
  body: string;
  reflection?: string | null;
  prayer?: string | null;
  author?: string | null;
  source: 'telegram' | 'manual' | 'api';
  devotionalDate: string;
  createdAt: string;
}

export const mobileDevotionalsApi = {
  getToday: async (): Promise<MobileDevotional | null> => {
    const local = await getLatestCachedDevotional<MobileDevotional>();
    if (local) {
      void request<MobileDevotional>('/api/devotionals/today')
        .then((item) => item && cacheDevotional(item))
        .catch(() => undefined);
      return local;
    }
    try {
      const item = await request<MobileDevotional>('/api/devotionals/today');
      if (item) await cacheDevotional(item);
      return item;
    } catch (err) {
      console.warn('[mobile-api] Failed to fetch today devotional:', err);
      return null;
    }
  },

  getList: async (limit = 20, offset = 0): Promise<{ items: MobileDevotional[]; total: number }> => {
    const cached = await getCachedDevotionalList<MobileDevotional>(Math.max(30, limit + offset));
    if (cached.length) {
      void request<{ items: MobileDevotional[]; total: number }>(
        `/api/devotionals?limit=${limit}&offset=${offset}`
      ).then(async (result) => {
        for (const item of result.items ?? []) await cacheDevotional(item);
      }).catch(() => undefined);
      return { items: cached.slice(offset, offset + limit), total: cached.length };
    }
    const result = await request<{ items: MobileDevotional[]; total: number }>(
      `/api/devotionals?limit=${limit}&offset=${offset}`
    );
    for (const item of result.items ?? []) await cacheDevotional(item);
    return result;
  },

  getById: async (id: number): Promise<MobileDevotional> => {
    try {
      const item = await request<MobileDevotional>(`/api/devotionals/${id}`);
      await cacheDevotional(item);
      return item;
    } catch (error) {
      const cached = await getCachedContent<MobileDevotional>('devotional', String(id));
      if (cached) return cached;
      throw error;
    }
  },
};

// ── Hymns API ────────────────────────────────────────────────────────────────
export interface MobileHymn {
  id: number;
  hymnNumber: number;
  title: string;
  category?: string | null;
  author?: string | null;
  lyrics: string;
  chorus?: string | null;
  sheetMusicUrl?: string | null;
  audioUrl?: string | null;
}

export const mobileHymnsApi = {
  getList: async (search?: string, category?: string): Promise<MobileHymn[]> => {
    const params = new URLSearchParams();
    if (search) params.append('search', search);
    if (category) params.append('category', category);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return request<MobileHymn[]>(`/api/hymns${qs}`);
  },

  getRandom: async (): Promise<MobileHymn | null> => {
    try {
      return await request<MobileHymn>('/api/hymns/random');
    } catch {
      return null;
    }
  },

  getCategories: async (): Promise<string[]> => {
    return request<string[]>('/api/hymns/categories');
  },

  getById: async (id: number): Promise<MobileHymn> => {
    return request<MobileHymn>(`/api/hymns/${id}`);
  },

  getByNumber: async (hymnNumber: number): Promise<MobileHymn> => {
    return request<MobileHymn>(`/api/hymns/number/${hymnNumber}`);
  },
};

// ── Bible Scripture API ──────────────────────────────────────────────────────
export interface MobileVerseOfTheDay {
  id: number;
  bookNumber: number;
  bookName: string;
  chapter: number;
  verse: number;
  text: string;
  translation: string;
}

export const mobileBibleApi = {
  getRandomVerse: async (translation = 'KJV'): Promise<MobileVerseOfTheDay | null> => {
    try {
      return await request<MobileVerseOfTheDay>(`/api/bible/random?translation=${translation}`);
    } catch {
      return null;
    }
  },

  getTranslations: async () => {
    return request<Array<{ shortName: string; fullName: string; language: string }>>(
      '/api/bible/translations/popular'
    );
  },

  getBooks: async () => {
    return request<Array<{ id: number; name: string; shortName: string; testament: string; chapters: number }>>(
      '/api/bible/books'
    );
  },

  getVerses: async (bookNumber: number, chapter: number, translation = 'KJV') => {
    return request<Array<{ id: number; bookNumber: number; chapter: number; verse: number; text: string; translation: string }>>(
      `/api/bible/verses?bookNumber=${bookNumber}&chapter=${chapter}&translation=${translation}`
    );
  },
};

// ── Community & Sunday School API ────────────────────────────────────────────
export interface MobileGroup {
  id: number;
  name: string;
  slug: string;
  description?: string | null;
  category: string;
  inviteCode?: string | null;
  role: string;
}

export interface MobileAnnouncement {
  id: number;
  title: string;
  body: string;
  priority: 'normal' | 'high' | 'urgent';
  createdAt: string;
}

export interface MobileStudent {
  userId: string;
  name: string;
  email: string;
  role: string;
  chaptersCompleted?: number;
  readingMinutes?: number;
  streakDays?: number;
}

export const mobileCommunityApi = {
  getMyGroups: async (): Promise<MobileGroup[]> => {
    try {
      return await request<MobileGroup[]>('/api/community/my-groups');
    } catch (err) {
      console.warn('[mobile-api] Failed to fetch groups:', err);
      return [];
    }
  },

  getGroupDetails: async (groupId: number) => {
    return request<any>(`/api/community/groups/${groupId}`);
  },

  joinGroup: async (inviteCode: string, whatsappNumber?: string) => {
    return request<any>('/api/groups/join', {
      method: 'POST',
      body: JSON.stringify({
        inviteCode: inviteCode.trim(),
        whatsappNumber: whatsappNumber?.trim() || undefined,
      }),
    });
  },

  getRoster: async (groupId: number): Promise<{ students: MobileStudent[] }> => {
    return request<{ students: MobileStudent[] }>(`/api/dashboard/roster?groupId=${groupId}`);
  },

  createAttendanceSession: async (groupId: number, title?: string, sessionType = 'sunday_school') => {
    return request<any>('/api/attendance/session', {
      method: 'POST',
      body: JSON.stringify({ groupId, title, sessionType }),
    });
  },

  recordAttendance: async (
    sessionId: number,
    records: Array<{
      userId?: string;
      guestName?: string;
      guestPhone?: string;
      isGuest?: boolean;
      status: 'present' | 'absent' | 'excused' | 'late';
      notes?: string;
    }>
  ) => {
    return request<any>('/api/attendance/record', {
      method: 'POST',
      body: JSON.stringify({ sessionId, records }),
    });
  },

  createAnnouncement: async (
    groupId: number,
    title: string,
    body: string,
    priority: 'normal' | 'high' | 'urgent' = 'normal'
  ) => {
    return request<any>('/api/announcements', {
      method: 'POST',
      body: JSON.stringify({ groupId, title, body, priority }),
    });
  },

  getWeeklyReport: async (groupId: number) => {
    return request<any>(`/api/dashboard/reports/weekly?groupId=${groupId}`);
  },

  sendChatMessage: async (data: {
    channelType: 'general' | 'community' | 'group' | 'dm' | 'leadership';
    communityId?: string;
    groupId?: number;
    receiverId?: string;
    content: string;
    mediaUrl?: string;
    isAnnouncement?: boolean;
    isEncrypted?: boolean;
    clientMessageId?: string;
    /** Internal sync override; never included in the JSON request body. */
    accessToken?: string;
  }) => {
    const { accessToken, ...messageData } = data;
    const result = await request<any>('/api/chat/messages', {
      method: 'POST',
      headers: accessToken ? { Authorization: 'Bearer ' + accessToken } : undefined,
      body: JSON.stringify(messageData),
    });
    if (!accessToken) {
      void recordMobileActivity('chat.message_sent', {
        channelType: data.channelType,
        groupId: data.groupId ?? null,
        communityId: data.communityId ?? null,
      }).catch(() => undefined);
    }
    return result;
  },

  listChatMessages: async (channelType: string, options: { groupId?: number; communityId?: string } = {}) => {
    let url = `/api/chat/messages?channelType=${channelType}`;
    if (options.groupId) url += `&groupId=${options.groupId}`;
    if (options.communityId) url += `&communityId=${options.communityId}`;
    return request<any[]>(url);
  },

  moderateChatMessage: async (messageId: number, action: 'pin' | 'unpin' | 'delete' | 'keep' | 'unkeep') => {
    return request<{ success: boolean; message: string; action: string }>(
      `/api/chat/messages/${messageId}/moderate`,
      {
        method: 'POST',
        body: JSON.stringify({ action }),
      },
    );
  },

  createChatArchiveSnapshot: async (data: { communityId?: string; groupId?: number; channelType?: string }) => {
    return request<any>('/api/chat/archives/snapshot', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  listChatArchives: async (options: { communityId?: string; groupId?: number } = {}) => {
    let url = '/api/chat/archives';
    const params = new URLSearchParams();
    if (options.communityId) params.append('communityId', options.communityId);
    if (options.groupId) params.append('groupId', String(options.groupId));
    const qs = params.toString();
    if (qs) url += `?${qs}`;
    return request<any[]>(url);
  },

  downloadChatArchive: async (snapshotId: number) => {
    return request<{ snapshot: any; messages: any[]; totalMessages: number }>(
      `/api/chat/archives/${snapshotId}/download`,
    );
  },
};

// ── Backend Health & Connection Diagnostic ───────────────────────────────────
export async function checkBackendConnection(): Promise<{
  connected: boolean;
  url: string;
  statusText: string;
  details?: any;
}> {
  try {
    const res = await request<any>('/api/sync/health');
    return {
      connected: true,
      url: BASE_URL,
      statusText: 'Connected (NestJS Backend)',
      details: res,
    };
  } catch (err: any) {
    return {
      connected: false,
      url: BASE_URL,
      statusText: err.message || 'Connection failed',
    };
  }
}


// ── Personal and dashboard notifications API ─────────────────────────────────
export interface MobileNotification {
  id: number;
  title: string;
  body: string;
  category: string;
  resourceType?: string | null;
  resourceId?: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface MobileNotificationSummary {
  items: MobileNotification[];
  unreadCount: number;
  canSend: boolean;
}

async function updateCachedNotifications(
  ownerUserId: string,
  update: (items: MobileNotification[]) => MobileNotification[],
): Promise<void> {
  const session = await getMobileSessionContext();
  if (!session || session.userId !== ownerUserId) {
    throw new Error('The signed-in account changed; notification update was not applied.');
  }
  const key = PRIVATE_CACHE_PREFIX + ownerUserId + ':/api/notifications';
  const raw = await getDurableValue(key);
  const items = raw ? JSON.parse(raw) as MobileNotification[] : [];
  await setDurableValue(key, JSON.stringify(update(items)));
}

function isNetworkUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /network request failed|networkerror|failed to fetch|fetch failed|offline|timed out|timeout/i.test(message)
    && !/HTTP\s+[45]\d\d/i.test(message);
}

export const mobileNotificationsApi = {
  getList: () => request<MobileNotification[]>('/api/notifications'),
  markRead: async (id: number) => {
    const session = await getMobileSessionContext();
    if (!session) throw new Error('Sign in to update notifications.');
    try {
      return await request<{ success: boolean }>('/api/notifications/' + id + '/read', {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + session.accessToken },
      });
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      await updateCachedNotifications(session.userId, (items) => items.map((item) => item.id === id ? { ...item, isRead: true } : item));
      await recordMobileActivity('notification.mark_read', { notificationId: id }, session.userId);
      return { success: true };
    }
  },
  markAllRead: async () => {
    const session = await getMobileSessionContext();
    if (!session) throw new Error('Sign in to update notifications.');
    try {
      return await request<{ success: boolean; updated: number }>('/api/notifications/read-all', {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + session.accessToken },
      });
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      // Capture the action-time boundary so replay cannot mark later notifications read.
      const createdBefore = new Date().toISOString();
      const cutoffMs = Date.parse(createdBefore);
      await updateCachedNotifications(session.userId, (items) => items.map((item) =>
        Date.parse(item.createdAt) <= cutoffMs ? { ...item, isRead: true } : item
      ));
      await recordMobileActivity('notification.mark_all_read', { createdBefore }, session.userId);
      return { success: true, updated: 0 };
    }
  },
  recordSecurityEvent: (eventType: 'sign_in' | 'account_created') =>
    request<{ recorded: boolean }>('/api/notifications/security-event', {
      method: 'POST',
      body: JSON.stringify({ eventType }),
    }),
  getSummary: () => request<MobileNotificationSummary>('/api/mobile/notifications'),
  markDashboardRead: async (id: number) => {
    await queueDashboardNotificationRead(id);
    return { success: true };
  },
  broadcast: (title: string, body: string, category: 'announcement' | 'reminder' | 'system' = 'announcement') =>
    request<{ success: boolean; recipientCount: number; realtimeDelivered: boolean }>('/api/mobile/notifications/broadcast', {
      method: 'POST', body: JSON.stringify({ title, body, category }),
    }),
};

// ── The Gathering: anonymous suggestion arena ─────────────────────────────────
export interface MobileAttachment {
  url: string;
  publicId: string;
  resourceType: 'image' | 'video' | 'raw';
  mimeType: string;
  bytes: number;
  format?: string;
  version?: number;
}
export interface MobileGatheringPost {
  id: string;
  parentPostId: string | null;
  body: string;
  attachments: MobileAttachment[];
  authorAlias: string;
  createdAt: string;
  status: string;
}
export const mobileGatheringApi = {
  getEligibility: () => request<{ eligible: boolean; communityCount: number; identityProtectionConfigured: boolean; canManageBoxes: boolean }>('/api/mobile/gathering/eligibility'),
  getBoxes: () => request<any[]>('/api/mobile/gathering/boxes'),
  createBox: (title: string, description?: string) => request<any>('/api/mobile/gathering/boxes', { method: 'POST', body: JSON.stringify({ title, description }) }),
  getThreads: (boxId: string) => request<any[]>(`/api/mobile/gathering/boxes/${encodeURIComponent(boxId)}/threads`),
  getPosts: (threadId: string) => request<MobileGatheringPost[]>(`/api/mobile/gathering/threads/${encodeURIComponent(threadId)}/posts`),
  createThread: (
    boxId: string,
    title: string,
    body: string,
    attachments: MobileAttachment[] = [],
    clientMutationId?: string,
    initialPostMutationId?: string,
    accessToken?: string,
  ) =>
    request<{ id: string; title: string; status: string; deduplicated?: boolean }>(
      '/api/mobile/gathering/boxes/' + encodeURIComponent(boxId) + '/threads',
      {
        method: 'POST',
        headers: accessToken ? { Authorization: 'Bearer ' + accessToken } : undefined,
        body: JSON.stringify({ title, body, attachments, clientMutationId, initialPostMutationId }),
      },
    ),
  createPost: (
    threadId: string,
    body: string,
    parentPostId?: string,
    attachments: MobileAttachment[] = [],
    clientMutationId?: string,
    accessToken?: string,
  ) =>
    request<any>('/api/mobile/gathering/threads/' + encodeURIComponent(threadId) + '/posts', {
      method: 'POST',
      headers: accessToken ? { Authorization: 'Bearer ' + accessToken } : undefined,
      body: JSON.stringify({ body, parentPostId, attachments, clientMutationId }),
    }),
  uploadSignature: (resourceType: 'image' | 'video' | 'raw' = 'image') =>
    request<{ uploadUrl: string; publicId: string; resourceType: string; fields: Record<string, string | number | boolean> }>('/api/mobile/gathering/uploads/signature', {
      method: 'POST', body: JSON.stringify({ resourceType }),
    }),
  reportPost: (postId: string, reason: string) =>
    request<{ success: boolean }>(`/api/mobile/gathering/posts/${encodeURIComponent(postId)}/report`, {
      method: 'POST', body: JSON.stringify({ reason }),
    }),
};

// ── Personal Bible Reading Journey ───────────────────────────────────────────
export const mobileReadingJourneyApi = {
  getCatalog: () => request<any[]>('/api/mobile/reading-journey/catalog'),
  getActive: () => request<any>('/api/mobile/reading-journey/active'),
  getAnalytics: () => request<any>('/api/mobile/reading-journey/analytics'),
  start: (planId: string) => request<any>('/api/mobile/reading-journey/start', { method: 'POST', body: JSON.stringify({ planId }) }),
  pause: () => request<any>('/api/mobile/reading-journey/pause', { method: 'POST', body: JSON.stringify({}) }),
  resume: () => request<any>('/api/mobile/reading-journey/resume', { method: 'POST', body: JSON.stringify({}) }),
  completeChapter: (bookNumber: number, chapter: number) =>
    request<{ success: boolean; alreadyCompleted: boolean }>('/api/mobile/reading-journey/complete', {
      method: 'POST', body: JSON.stringify({ bookNumber, chapter }),
    }),
};
