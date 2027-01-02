import { useState, useEffect, useRef, useCallback } from "react";
import { NativeSyntheticEvent, NativeScrollEvent } from "react-native";
import { ReadingTrackerService } from "../lib/readingTracker";

interface UseReadingTrackerOptions {
  bookNumber: number;
  chapter: number;
  translationCode?: string;
  translation?: string;
  startVerse?: number;
  endVerse?: number;
  versesRead?: number;
  groupId?: number;
  onReadCompleted?: () => void;
}

export function useReadingTracker({
  bookNumber,
  chapter,
  translationCode,
  translation,
  startVerse,
  endVerse,
  versesRead,
  groupId,
  onReadCompleted,
}: UseReadingTrackerOptions) {
  const contentId = `bible:${bookNumber}:${chapter}`;
  const [isCompleted, setIsCompleted] = useState<boolean>(false);
  const [scrollDepth, setScrollDepth] = useState<number>(0);
  const [pendingQueueCount, setPendingQueueCount] = useState<number>(0);

  const startTimeRef = useRef<number>(Date.now());
  const hasTriggeredRef = useRef<boolean>(false);
  // Use a ref for scroll depth inside callbacks to avoid re-creating them on every scroll frame
  const scrollDepthRef = useRef<number>(0);
  const shortChapterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset timer and state when book or chapter changes
  useEffect(() => {
    if (shortChapterTimerRef.current) clearTimeout(shortChapterTimerRef.current);
    shortChapterTimerRef.current = null;
    startTimeRef.current = Date.now();
    hasTriggeredRef.current = false;
    scrollDepthRef.current = 0;
    setIsCompleted(false);
    setScrollDepth(0);

    // Refresh pending offline queue count
    ReadingTrackerService.getQueue().then((q) => {
      setPendingQueueCount(q.length);
      const isAlreadyInQueue = q.some((item) => item.contentId === contentId);
      if (isAlreadyInQueue) {
        setIsCompleted(true);
        hasTriggeredRef.current = true;
      }
    });
    return () => {
      if (shortChapterTimerRef.current) clearTimeout(shortChapterTimerRef.current);
      shortChapterTimerRef.current = null;
    };
  }, [contentId]);

  /**
   * Dispatches reading completion to offline storage & triggers background sync
   */
  const markAsRead = useCallback(async () => {
    if (hasTriggeredRef.current) return;
    hasTriggeredRef.current = true;
    if (shortChapterTimerRef.current) clearTimeout(shortChapterTimerRef.current);
    shortChapterTimerRef.current = null;
    setIsCompleted(true);

    const timeSpentSeconds = Math.round((Date.now() - startTimeRef.current) / 1000);
    // Capture current scroll depth from ref (avoids stale closure / dep thrashing)
    const capturedScrollDepth = Math.min(100, scrollDepthRef.current);

    try {
      // A completion can happen before chapter verses finish loading. Never
      // persist a zero/invalid verse endpoint: one bad queued item can block
      // the entire offline sync batch.
      const hasValidVerseRange =
        Number.isInteger(startVerse) && (startVerse ?? 0) > 0 &&
        Number.isInteger(endVerse) && (endVerse ?? 0) > 0;
      await ReadingTrackerService.recordReading({
        contentId,
        contentType: "bible_chapter",
        bookNumber,
        chapter,
        translationCode: translationCode ?? translation,
        translation: translation ?? translationCode,
        ...(hasValidVerseRange ? { startVerse, endVerse } : {}),
        timeSpentSeconds,
        versesRead: hasValidVerseRange ? versesRead : 0,
        scrollDepth: capturedScrollDepth,
        groupId,
      });

      const queue = await ReadingTrackerService.getQueue();
      setPendingQueueCount(queue.length);

      if (onReadCompleted) {
        onReadCompleted();
      }
    } catch (err) {
      console.warn("[useReadingTracker] Error marking read:", err);
    }
  }, [contentId, bookNumber, chapter, translationCode, translation, startVerse, endVerse, versesRead, groupId, onReadCompleted]); // scrollDepth removed from deps

  /**
   * Scroll handler listening for >= 90% scroll depth
   */
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
      const totalHeight = contentSize.height - layoutMeasurement.height;

      if (totalHeight <= 0) {
        // Short chapter — full content fits in the viewport. Give the reader
        // two seconds to view it, then record completion if they do not scroll.
        if (!hasTriggeredRef.current && !shortChapterTimerRef.current) {
          shortChapterTimerRef.current = setTimeout(() => {
            shortChapterTimerRef.current = null;
            if (hasTriggeredRef.current) return;
            scrollDepthRef.current = 100;
            setScrollDepth(100);
            void markAsRead();
          }, 2000);
        }
        return;
      }
      if (shortChapterTimerRef.current) {
        clearTimeout(shortChapterTimerRef.current);
        shortChapterTimerRef.current = null;
      }

      const currentScrollRatio = (contentOffset.y + layoutMeasurement.height) / contentSize.height;
      const percentage = Math.min(100, Math.round(currentScrollRatio * 100));

      // Update ref synchronously (no re-render cost)
      scrollDepthRef.current = percentage;
      // Update state only when meaningfully different to minimize re-renders
      setScrollDepth((prev) => (Math.abs(prev - percentage) >= 5 ? percentage : prev));

      // Auto-trigger completion when reaching 90% scroll depth
      if (currentScrollRatio >= 0.90 && !hasTriggeredRef.current) {
        console.log(`[useReadingTracker] Reached 90% scroll depth for ${contentId}. Auto-marking as read.`);
        markAsRead();
      }
    },
    [contentId, markAsRead]
  );

  return {
    isCompleted,
    scrollDepth,
    pendingQueueCount,
    markAsRead,
    handleScroll,
  };
}
