// ==============================================================================
// Daily Love For Jesus - Mobile API Client
// Connected to NestJS Backend (REST & OpenAPI Endpoints)
// ==============================================================================

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getMobileAuthToken } from './supabase';
import { cacheDevotionals, getCachedDevotional, getCachedDevotionals } from './devotionalStorage';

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

function isPublicContentEndpoint(endpoint: string): boolean {
  return /^\/api\/(devotionals|hymns|bible)(\/|\?|$)/.test(endpoint);
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const shouldCache = method === 'GET' && isPublicContentEndpoint(endpoint);
  const cacheKey = `${PUBLIC_CACHE_PREFIX}${endpoint}`;
  let cached: T | null = null;

  if (shouldCache) {
    try {
      const raw = await AsyncStorage.getItem(cacheKey);
      if (raw) cached = JSON.parse(raw) as T;
    } catch {
      // A cache read failure must not prevent an online request.
    }
  }

  const url = `${BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

  try {
    const token = await getMobileAuthToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers as Record<string, string> || {}),
    };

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
    if (shouldCache) {
      try {
        await AsyncStorage.setItem(cacheKey, JSON.stringify(data));
      } catch (error) {
        console.warn('[mobile-api] Could not cache public content:', error);
      }
    }
    return data;
  } catch (error) {
    if (shouldCache && cached !== null) {
      console.info(`[mobile-api] Serving cached public content for ${endpoint}`);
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
  getCachedList: async (limit = 20, offset = 0): Promise<{ items: MobileDevotional[]; total: number }> => {
    const cached = await getCachedDevotionals<MobileDevotional>();
    return { items: cached.slice(offset, offset + limit), total: cached.length };
  },

  getCachedToday: async (): Promise<MobileDevotional | null> => {
    const cached = await getCachedDevotionals<MobileDevotional>();
    const today = new Date().toISOString().slice(0, 10);
    const nextScheduled = cached
      .filter((item) => (item.devotionalDate ?? '').slice(0, 10) >= today)
      .sort((a, b) => (a.devotionalDate ?? '').localeCompare(b.devotionalDate ?? ''))[0];
    return nextScheduled ?? cached[0] ?? null;
  },

  getToday: async (): Promise<MobileDevotional | null> => {
    try {
      const item = await request<MobileDevotional>('/api/devotionals/today');
      if (item) await cacheDevotionals([item]);
      return item;
    } catch (err) {
      console.warn("[mobile-api] Serving today's devotional from the offline archive:", err);
      return mobileDevotionalsApi.getCachedToday();
    }
  },

  getList: async (limit = 20, offset = 0): Promise<{ items: MobileDevotional[]; total: number }> => {
    try {
      const data = await request<{ items: MobileDevotional[]; total: number }>(
        `/api/devotionals?limit=${limit}&offset=${offset}`
      );
      await cacheDevotionals(data.items || []);
      return data;
    } catch (err) {
      console.warn('[mobile-api] Serving devotionals from the offline archive:', err);
      const cached = await getCachedDevotionals<MobileDevotional>();
      return { items: cached.slice(offset, offset + limit), total: cached.length };
    }
  },

  getById: async (id: number): Promise<MobileDevotional> => {
    try {
      const item = await request<MobileDevotional>(`/api/devotionals/${id}`);
      await cacheDevotionals([item]);
      return item;
    } catch (err) {
      const cached = await getCachedDevotional<MobileDevotional>(id);
      if (cached) return cached;
      throw err;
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
  getCachedList: async (category?: string): Promise<MobileHymn[]> => {
    const params = new URLSearchParams();
    if (category) params.append('category', category);
    const endpoint = params.toString() ? `/api/hymns?${params.toString()}` : '/api/hymns';
    try {
      const raw = await AsyncStorage.getItem(`${PUBLIC_CACHE_PREFIX}${endpoint}`);
      if (raw) {
        const parsed = JSON.parse(raw) as MobileHymn[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Fall back to the cached full catalogue below.
    }

    if (category) {
      try {
        const raw = await AsyncStorage.getItem(`${PUBLIC_CACHE_PREFIX}/api/hymns`);
        if (raw) {
          const parsed = JSON.parse(raw) as MobileHymn[];
          if (Array.isArray(parsed)) return parsed.filter((hymn) => hymn.category === category);
        }
      } catch {
        // No usable offline catalogue is available.
      }
    }
    return [];
  },

  getCachedCategories: async (): Promise<string[]> => {
    try {
      const raw = await AsyncStorage.getItem(`${PUBLIC_CACHE_PREFIX}/api/hymns/categories`);
      if (raw) {
        const parsed = JSON.parse(raw) as string[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Derive categories from the saved catalogue if the category endpoint is unavailable.
    }

    try {
      const raw = await AsyncStorage.getItem(`${PUBLIC_CACHE_PREFIX}/api/hymns`);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as MobileHymn[];
      if (!Array.isArray(parsed)) return [];
      return [...new Set(parsed.map((hymn) => hymn.category?.trim()).filter((category): category is string => Boolean(category)))].sort();
    } catch {
      return [];
    }
  },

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
  }) => {
    return request<any>('/api/chat/messages', {
      method: 'POST',
      body: JSON.stringify(data),
    });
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

export const mobileNotificationsApi = {
  getList: () => request<MobileNotification[]>('/api/notifications'),
  markRead: (id: number) => request<{ success: boolean }>(`/api/notifications/${id}/read`, { method: 'PATCH' }),
  markAllRead: () => request<{ success: boolean; updated: number }>('/api/notifications/read-all', { method: 'PATCH' }),
  recordSecurityEvent: (eventType: 'sign_in' | 'account_created') =>
    request<{ recorded: boolean }>('/api/notifications/security-event', {
      method: 'POST',
      body: JSON.stringify({ eventType }),
    }),
  getSummary: () => request<MobileNotificationSummary>('/api/mobile/notifications'),
  markDashboardRead: (id: number) =>
    request<{ success: boolean }>(`/api/mobile/notifications/${id}/read`, { method: 'POST', body: JSON.stringify({}) }),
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
  createThread: (boxId: string, title: string, body: string, attachments: MobileAttachment[] = []) =>
    request<{ id: string; title: string; status: string }>(`/api/mobile/gathering/boxes/${encodeURIComponent(boxId)}/threads`, {
      method: 'POST', body: JSON.stringify({ title, body, attachments }),
    }),
  createPost: (threadId: string, body: string, parentPostId?: string, attachments: MobileAttachment[] = []) =>
    request<any>(`/api/mobile/gathering/threads/${encodeURIComponent(threadId)}/posts`, {
      method: 'POST', body: JSON.stringify({ body, parentPostId, attachments }),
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
