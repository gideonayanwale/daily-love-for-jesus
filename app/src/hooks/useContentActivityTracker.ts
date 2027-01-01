import { useEffect, useRef } from 'react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';

export type TrackedContentType = 'bible_chapter' | 'devotional' | 'hymn' | 'reading_assignment';

interface ContentActivityOptions {
  contentId: string;
  contentType: TrackedContentType;
  bookNumber?: number;
  chapter?: number;
  versesRead?: number;
  translation?: string;
  translationCode?: string;
  startVerse?: number;
  endVerse?: number;
  enabled?: boolean;
}

/** Records active reading time in small idempotent intervals, including a final
 * partial interval when the reader leaves or backgrounds the page. */
export function useContentActivityTracker({
  contentId,
  contentType,
  bookNumber,
  chapter,
  versesRead = 0,
  translation,
  translationCode,
  startVerse,
  endVerse,
  enabled = true,
}: ContentActivityOptions) {
  const { isAuthenticated, hasProfile } = useAuth();
  const mutation = trpc.activity.record.useMutation();
  const trpcUtils = trpc.useUtils();
  const mutateRef = useRef(mutation.mutate);
  const utilsRef = useRef(trpcUtils);

  useEffect(() => {
    mutateRef.current = mutation.mutate;
    utilsRef.current = trpcUtils;
  }, [mutation.mutate, trpcUtils]);

  useEffect(() => {
    if (!enabled || !contentId || !isAuthenticated || !hasProfile) return;

    let segmentStartedAt = Date.now();
    const makeUuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
      const random = Math.random() * 16 | 0;
      return (character === 'x' ? random : (random & 0x3 | 0x8)).toString(16);
    });
    const sessionId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : makeUuid();
    let completionRecorded = false;
    let visible = document.visibilityState === 'visible';
    let maxScrollDepth = 0;
    let firstVerseRead: number | null = startVerse ?? null;
    let lastVerseRead: number | null = endVerse ?? null;

    const updateScrollDepth = () => {
      const root = document.documentElement;
      const fullHeight = Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0);
      const scrollable = fullHeight - window.innerHeight;
      const depth = scrollable <= 0
        ? 100
        : Math.round(((window.scrollY + window.innerHeight) / fullHeight) * 100);
      maxScrollDepth = Math.max(maxScrollDepth, Math.min(100, Math.max(0, depth)));
      document.querySelectorAll<HTMLElement>('[id^="verse-"]').forEach((element) => {
        const bounds = element.getBoundingClientRect();
        if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) return;
        const verseNumber = Number(element.id.slice("verse-".length));
        if (!Number.isInteger(verseNumber) || verseNumber < 1) return;
        firstVerseRead = firstVerseRead === null ? verseNumber : Math.min(firstVerseRead, verseNumber);
        lastVerseRead = lastVerseRead === null ? verseNumber : Math.max(lastVerseRead, verseNumber);
      });
    };

    const flush = (force = false) => {
      if (!visible) return;
      const seconds = Math.floor((Date.now() - segmentStartedAt) / 1000);
      if (seconds < 1 || (seconds < 5 && !force)) return;
      segmentStartedAt = Date.now();
      const isFirstCompletion = maxScrollDepth >= 90 && !completionRecorded;
      const clientLogId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `web_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      if (isFirstCompletion) completionRecorded = true;
      mutateRef.current({
        contentId,
        contentType,
        sessionId,
        bookNumber,
        chapter,
        // Count verses only on the completion record. Partial flushes retain their
        // observed range but must not add the same cumulative span repeatedly.
        versesRead: isFirstCompletion ? versesRead : 0,
        translation: translation ?? translationCode,
        translationCode: translationCode ?? translation,
        startVerse: firstVerseRead ?? undefined,
        endVerse: lastVerseRead ?? undefined,
        timeSpent: Math.max(1, seconds),
        scrollDepth: maxScrollDepth,
        completedAt: new Date().toISOString(),
        clientLogId,
      }, {
        // Refresh only the authenticated member's own history after a segment is accepted.
        onSuccess: () => { void utilsRef.current.activity.summary.invalidate(); },
        onError: (error) => {
          if (isFirstCompletion) completionRecorded = false;
          console.warn('[activity] Could not record reading activity:', error.message);
        },
      });
    };

    const onForceComplete = () => { maxScrollDepth = 100; flush(true); };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flush(true);
        visible = false;
      } else {
        visible = true;
        segmentStartedAt = Date.now();
        updateScrollDepth();
      }
    };

    updateScrollDepth();
    window.addEventListener('scroll', updateScrollDepth, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('dlfj:activity-complete', onForceComplete);
    const interval = window.setInterval(flush, 30_000);

    return () => {
      flush(true);
      window.clearInterval(interval);
      window.removeEventListener('scroll', updateScrollDepth);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('dlfj:activity-complete', onForceComplete);
    };
  }, [contentId, contentType, bookNumber, chapter, versesRead, translation, translationCode, startVerse, endVerse, enabled, isAuthenticated, hasProfile]);
}
