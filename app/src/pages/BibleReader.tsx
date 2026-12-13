import { useState, useEffect, useRef, useCallback } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router";
import { trpc } from "@/providers/trpc";
import { getSupabaseAccessToken } from "@/lib/supabase";
import { useAuth } from "@/hooks/useAuth";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Type,
  Share2,
  Volume2,
  VolumeX,
  Pause,
  Play,
  Download,
  Trash2,
  Check,
  Columns,
  Highlighter,
  Globe,
  Loader2,
  Sparkles,
  Music,
} from "lucide-react";
import { toast } from "sonner";
import { TranslationSelectorModal } from "@/components/TranslationSelectorModal";
import { CompareVersesModal } from "@/components/CompareVersesModal";
import { AiStudyModal } from "@/components/AiStudyModal";
import { bibleNarrator } from "@/lib/bibleAudio";
import {
  saveOfflineChapter,
  getOfflineChapter,
  deleteOfflineChapter,
  queueReadingLog,
  getPendingReadingLogs,
  deletePendingReadingLogs,
  type OfflineVerse,
  type ReadingLogSyncItem,
} from "@/lib/bibleOffline";
import {
  lookupYorubaAudio,
  downloadYorubaAudioChapter,
  deleteDownloadedYorubaAudio,
  type YorubaAudioInfo,
} from "@/lib/yorubaAudio";


const HIGHLIGHT_COLORS = [
  { id: "amber", bg: "bg-amber-100/80 dark:bg-amber-950/40 text-amber-900 border-amber-300" },
  { id: "emerald", bg: "bg-emerald-100/80 dark:bg-emerald-950/40 text-emerald-900 border-emerald-300" },
  { id: "rose", bg: "bg-rose-100/80 dark:bg-rose-950/40 text-rose-900 border-rose-300" },
  { id: "sky", bg: "bg-sky-100/80 dark:bg-sky-950/40 text-sky-900 border-sky-300" },
] as const;

export default function BibleReader() {
  const { bookNumber, chapter } = useParams<{
    bookNumber: string;
    chapter: string;
  }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isAuthenticated, session } = useAuth();
  const bNum = Number(bookNumber ?? "1");
  const chNum = Number(chapter ?? "1");
  const groupIdValue = Number(searchParams.get("groupId"));
  const assignmentIdValue = Number(searchParams.get("assignmentId"));
  const readingGroupId = Number.isSafeInteger(groupIdValue) && groupIdValue > 0 ? groupIdValue : undefined;
  const readingAssignmentId =
    readingGroupId && Number.isSafeInteger(assignmentIdValue) && assignmentIdValue > 0
      ? assignmentIdValue
      : undefined;

  // Translation State
  const [translation, setTranslation] = useState<string>(() => {
    const language = new URLSearchParams(window.location.search).get("language");
    const preferred = localStorage.getItem("preferred_bible_translation") || "KJV";
    if (language === "yo") return "DABIBLE_YO";
    if (language === "en" && preferred === "DABIBLE_YO") return "KJV";
    return preferred;
  });
  const [isTranslationModalOpen, setIsTranslationModalOpen] = useState(false);
  const translationLabel = translation === "DABIBLE_YO" ? "Yorùbá (DaBible)" : translation;

  // Compare Verses State
  const [compareVerseNumber, setCompareVerseNumber] = useState<number | null>(null);

  // AI Study Guide State
  const [isAiStudyModalOpen, setIsAiStudyModalOpen] = useState(false);
  const [aiStudyVerse, setAiStudyVerse] = useState<{ scripture: string; text: string } | null>(null);

  // Reader Settings
  const [fontSize, setFontSize] = useState<"sm" | "md" | "lg">("md");
  const [selectedVerse, setSelectedVerse] = useState<number | null>(null);

  // Audio Narration State
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [isAudioPaused, setIsAudioPaused] = useState(false);
  const [activeNarratedVerse, setActiveNarratedVerse] = useState<number | null>(null);
  const [audioSpeed, setAudioSpeed] = useState<number>(1.0);

  // Yoruba DaBible Audio State (lookup & download to local storage)
  const [yorubaAudio, setYorubaAudio] = useState<YorubaAudioInfo | null>(null);
  const [showYorubaBar, setShowYorubaBar] = useState(false);
  const [isYorubaPlaying, setIsYorubaPlaying] = useState(false);
  const [isDownloadingYoruba, setIsDownloadingYoruba] = useState(false);
  const yorubaAudioRef = useRef<HTMLAudioElement | null>(null);

  // Offline Download State
  const [offlineChapterStatus, setOfflineChapterStatus] = useState({ key: "", downloaded: false });
  const currentOfflineKey = `${translation}:${bNum}:${chNum}`;
  const isCurrentTranslationDownloaded = offlineChapterStatus.key === currentOfflineKey && offlineChapterStatus.downloaded;
  const [isDownloading, setIsDownloading] = useState(false);
  const [offlineCache, setOfflineCache] = useState<{ key: string; verses: OfflineVerse[] | null } | null>(null);

  const [yorubaDownloadProgress, setYorubaDownloadProgress] = useState(0);

  // Highlights state: { [verseNum]: colorId }
  const [highlights, setHighlights] = useState<Record<number, string>>(() => {
    try {
      const saved = localStorage.getItem(`highlights:${bNum}:${chNum}`);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const verseContainerRef = useRef<HTMLDivElement>(null);

  // Save preferred translation
  const handleSelectTranslation = (newTrans: string) => {
    setTranslation(newTrans);
    localStorage.setItem("preferred_bible_translation", newTrans);
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (newTrans === "DABIBLE_YO") next.set("language", "yo");
      else next.set("language", "en");
      return next;
    }, { replace: true });
    toast.success(`Switched to ${newTrans === "DABIBLE_YO" ? "Yorùbá (DaBible)" : newTrans} translation`);
  };

  // Check offline status
  useEffect(() => {
    let active = true;
    void getOfflineChapter(translation, bNum, chNum).then((cached) => {
      if (active) setOfflineChapterStatus({ key: currentOfflineKey, downloaded: Boolean(cached?.length) });
    });
    return () => { active = false; };
  }, [translation, bNum, chNum, currentOfflineKey]);

  // Load Book metadata
  const { data: book, isLoading: isBookLoading, isError: isBookError } = trpc.bible.bookById.useQuery({
    id: bNum,
  }, {
    enabled: Number.isSafeInteger(bNum) && bNum >= 1 && bNum <= 66,
  });

  // The URL param holds the book PK (id). Once loaded, use the actual bookNumber
  // field for chapter/verse queries which are keyed on the sequential book number.
  useEffect(() => {
    if (!Number.isSafeInteger(bNum) || bNum < 1 || bNum > 66 ||
        !Number.isSafeInteger(chNum) || chNum < 1 || chNum > 150) {
      navigate('/bible', { replace: true });
      return;
    }
    if (!isBookLoading && (isBookError || !book)) {
      navigate('/bible', { replace: true });
      return;
    }
    if (!isBookLoading && book && chNum > book.chapters) {
      navigate(`/bible/${bNum}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`, { replace: true });
    }
  }, [bNum, chNum, isBookLoading, isBookError, book, navigate, searchParams]);

  const bookNum = book?.bookNumber ?? bNum;

  // Load chapters for book
  const { data: chaptersList } = trpc.bible.chapters.useQuery({
    bookNumber: bookNum,
  }, {
    enabled: Number.isSafeInteger(bookNum) && bookNum >= 1 && bookNum <= 66,
  });

  // Load Verses from tRPC (which queries local DB or Bolls Life API)
  const {
    data: fetchedVerses,
    isLoading: isQueryLoading,
    isError: isVersesError,
    refetch: refetchVerses,
  } = trpc.bible.verses.useQuery(
    {
      bookNumber: bookNum,
      chapter: chNum,
      translation,
    },
    {
      retry: 1,
      staleTime: 1000 * 60 * 30, // 30 minutes
      enabled: translation !== "DABIBLE_YO" && Number.isSafeInteger(bookNum) && bookNum >= 1 && bookNum <= 66 && Number.isSafeInteger(chNum) && chNum >= 1 && chNum <= 150,
    }
  );

  const offlineCacheKey = `${translation}:${bNum}:${chNum}`;


  const {
    data: daBibleFetchedVerses,
    isLoading: isDaBibleLoading,
    isError: isDaBibleError,
    refetch: refetchDaBible,
  } = trpc.bible.daBibleYorubaChapter.useQuery(
    { bookNumber: bookNum, chapter: chNum },
    {
      enabled: translation === "DABIBLE_YO" && !!book && Number.isSafeInteger(bookNum) && Number.isSafeInteger(chNum),
      retry: 1,
      staleTime: 1000 * 60 * 30,
    },
  );

  // Load a locally cached chapter without briefly showing the previous chapter's verses.
  useEffect(() => {
    getOfflineChapter(translation, bNum, chNum).then((cached) => {
      setOfflineCache({ key: offlineCacheKey, verses: cached && cached.length > 0 ? cached : null });
    });
  }, [translation, bNum, chNum, offlineCacheKey]);

  const offlineVerses = offlineCache?.key === offlineCacheKey ? offlineCache.verses : null;
  const daBibleVerses = daBibleFetchedVerses ?? null;
  const daBibleError = isDaBibleError ? "DaBible could not retrieve this chapter." : null;

  // When remote verses arrive, auto-cache to IndexedDB
  useEffect(() => {
    if (fetchedVerses && fetchedVerses.length > 0) {
      void saveOfflineChapter(translation, bNum, chNum, fetchedVerses as OfflineVerse[])
        .then(() => setOfflineChapterStatus({ key: currentOfflineKey, downloaded: true }))
        .catch((error) => console.warn("Could not cache Bible chapter:", error));
    }
  }, [fetchedVerses, translation, bNum, chNum, currentOfflineKey]);

  useEffect(() => {
    if (translation === "DABIBLE_YO" && daBibleFetchedVerses?.length) {
      void saveOfflineChapter("DABIBLE_YO", bNum, chNum, daBibleFetchedVerses as OfflineVerse[])
        .then(() => setOfflineChapterStatus({ key: currentOfflineKey, downloaded: true }))
        .catch((error) => console.warn("Could not cache DaBible Yorùbá chapter:", error));
    }
  }, [daBibleFetchedVerses, translation, bNum, chNum, currentOfflineKey]);

  const verses = translation === "DABIBLE_YO" ? daBibleVerses ?? offlineVerses : fetchedVerses ?? offlineVerses;
  const isLoading = isBookLoading || (translation === "DABIBLE_YO" ? isDaBibleLoading && !offlineVerses : isQueryLoading && !offlineVerses);

  // Cleanup audio on unmount or navigation
  useEffect(() => {
    return () => {
      bibleNarrator.stop();
      if (yorubaAudioRef.current) {
        yorubaAudioRef.current.pause();
      }
    };
  }, [bNum, chNum, translation]);

  // Sync Yoruba audio lookup (DaBible / Bibeli Mímọ́)
  useEffect(() => {
    lookupYorubaAudio(bookNum, chNum, book?.name || "Bibeli Mímọ́").then((info) => {
      setYorubaAudio(info);
    });
    if (yorubaAudioRef.current) {
      yorubaAudioRef.current.pause();
      setIsYorubaPlaying(false);
    }
  }, [bNum, chNum, book?.name, bookNum]);

  // Reading tracking is account-scoped. Authenticated events are queued in IndexedDB
  // and removed only after the backend confirms successful synchronization.
  const [isChapterCompleted, setIsChapterCompleted] = useState<boolean>(false);
  const readingStartTimeRef = useRef<number>(0);
  const hasTriggeredReadRef = useRef<boolean>(false);
  const isSyncingReadingLogsRef = useRef(false);
  const readingProgressKey = user?.id ?? "guest";

  const syncPendingReadingLogs = useCallback(async (): Promise<boolean> => {
    if (!isAuthenticated || !user?.id || !navigator.onLine || isSyncingReadingLogsRef.current) return false;
    isSyncingReadingLogsRef.current = true;
    try {
      const authToken = await getSupabaseAccessToken();
      if (!authToken) return false;

      const pendingLogs = await getPendingReadingLogs(user.id);
      if (pendingLogs.length === 0) return true;

      // The API accepts at most 100 records per request. Drain larger offline queues in batches.
      for (let offset = 0; offset < pendingLogs.length; offset += 100) {
        const batch = pendingLogs.slice(offset, offset + 100);
        const response = await fetch("/api/tracking/sync", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ logs: batch }),
        });
        if (!response.ok) {
          throw new Error(`Reading log sync returned HTTP ${response.status}`);
        }
        const result = await response.json() as { success?: boolean };
        if (!result.success) throw new Error("The reading log service did not confirm synchronization.");
        await deletePendingReadingLogs(user.id, batch.map((log) => log.clientLogId));
      }
      return true;
    } finally {
      isSyncingReadingLogsRef.current = false;
    }
  }, [isAuthenticated, user?.id]);

  // Retry queued events after sign-in, session refresh, or network restoration.
  useEffect(() => {
    if (!isAuthenticated || !user?.id || !session?.access_token) return;
    let active = true;
    const flushQueue = () => {
      if (!active || !navigator.onLine) return;
      void syncPendingReadingLogs().catch((error: unknown) => {
        console.warn("Reading progress remains queued for retry:", error);
      });
    };
    flushQueue();
    window.addEventListener("online", flushQueue);
    window.addEventListener("focus", flushQueue);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") flushQueue();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const retryInterval = window.setInterval(flushQueue, 5 * 60 * 1000);
    return () => {
      active = false;
      window.removeEventListener("online", flushQueue);
      window.removeEventListener("focus", flushQueue);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearInterval(retryInterval);
    };
  }, [isAuthenticated, user?.id, session?.access_token, syncPendingReadingLogs]);

  // Hydrate completion state for this account and chapter when the route changes.
  useEffect(() => {
    let stored = false;
    try {
      stored = localStorage.getItem(`chapter_read:${readingProgressKey}:${bookNum}:${chNum}`) === "true";
    } catch {
      // Storage may be unavailable in private browsing.
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsChapterCompleted(stored);
    hasTriggeredReadRef.current = stored;
    readingStartTimeRef.current = Date.now();
  }, [bookNum, chNum, readingProgressKey]);

  const markChapterAsRead = useCallback(async () => {
    if (hasTriggeredReadRef.current || isChapterCompleted) return;
    hasTriggeredReadRef.current = true;
    setIsChapterCompleted(true);
    try {
      localStorage.setItem(`chapter_read:${readingProgressKey}:${bookNum}:${chNum}`, "true");
    } catch {
      // Local persistence is optional; authenticated sync is attempted below.
    }

    // Record observed time and scroll depth rather than inventing completion metrics.
    const timeSpent = Math.max(0, Math.round((Date.now() - readingStartTimeRef.current) / 1000));
    const scrollableHeight = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const scrollDepth = scrollableHeight > 0
      ? Math.min(100, Math.round((window.scrollY / scrollableHeight) * 100))
      : 100;

    // Public/guest reading stays local. Do not send anonymous requests to an auth-only endpoint.
    if (!isAuthenticated || !user?.id) return;

    const randomId = window.crypto.randomUUID ? window.crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const log: ReadingLogSyncItem = {
      contentId: readingAssignmentId
        ? `reading-assignment:${readingAssignmentId}:bible:${bookNum}:${chNum}`
        : `bible:${bookNum}:${chNum}`,
      contentType: readingAssignmentId ? "reading_assignment" : "bible_chapter",
      bookNumber: bookNum,
      chapter: chNum,
      timeSpent,
      scrollDepth,
      completedAt: new Date().toISOString(),
      clientLogId: `web_${randomId}`,
      ...(readingGroupId ? { groupId: readingGroupId } : {}),
      ...(readingAssignmentId ? { assignmentId: readingAssignmentId } : {}),
    };

    try {
      await queueReadingLog(user.id, log);
      const synced = await syncPendingReadingLogs();
      if (synced) {
        toast.success(`${book?.name ?? "Chapter"} ${chNum} reading recorded!`);
      } else {
        toast.info("Reading progress is saved on this device and will sync when your account replication or network connection is ready.");
      }
    } catch (error) {
      console.warn("Could not queue reading progress for synchronization:", error);
      toast.error("Reading progress was marked on this device, but could not be queued for account sync.");
    }
  }, [bookNum, chNum, isChapterCompleted, readingProgressKey, isAuthenticated, user, syncPendingReadingLogs, book, readingGroupId, readingAssignmentId]);
  // Scroll listener for 85% depth
  useEffect(() => {
    const onScroll = () => {
      if (hasTriggeredReadRef.current) return;
      const scrollHeight = document.documentElement.scrollHeight - window.innerHeight;
      if (scrollHeight > 0 && window.scrollY / scrollHeight >= 0.85) {
        markChapterAsRead();
      }
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [bNum, chNum, markChapterAsRead]);

  // Audio narration controls
  const handleToggleAudio = () => {
    if (!verses || verses.length === 0) return;

    if (isPlayingAudio) {
      if (isAudioPaused) {
        bibleNarrator.resume();
        setIsAudioPaused(false);
      } else {
        bibleNarrator.pause();
        setIsAudioPaused(true);
      }
      return;
    }

    const verseTexts = verses.map((v) => `${v.verse}. ${v.text}`);
    const startIndex = selectedVerse
      ? Math.max(0, verses.findIndex((v) => v.verse === selectedVerse))
      : 0;

    bibleNarrator.setRate(audioSpeed);
    bibleNarrator.startNarration(
      verseTexts,
      startIndex,
      (idx) => {
        const v = verses[idx];
        if (v) {
          setActiveNarratedVerse(v.verse);
        }
      },
      () => {
        setIsPlayingAudio(false);
        setIsAudioPaused(false);
        setActiveNarratedVerse(null);
      }
    );

    setIsPlayingAudio(true);
    setIsAudioPaused(false);
  };

  const handleStopAudio = () => {
    bibleNarrator.stop();
    setIsPlayingAudio(false);
    setIsAudioPaused(false);
    setActiveNarratedVerse(null);
  };

  const handleSpeedCycle = () => {
    const speeds = [1.0, 1.25, 1.5, 0.75];
    const nextIdx = (speeds.indexOf(audioSpeed) + 1) % speeds.length;
    const nextSpeed = speeds[nextIdx];
    setAudioSpeed(nextSpeed);
    bibleNarrator.setRate(nextSpeed);
  };

  const handleToggleYorubaAudio = () => {
    if (!yorubaAudio) return;
    if (isPlayingAudio) {
      handleStopAudio();
    }
    if (!yorubaAudioRef.current) {
      yorubaAudioRef.current = new Audio(yorubaAudio.streamUrl);
      yorubaAudioRef.current.onended = () => setIsYorubaPlaying(false);
      yorubaAudioRef.current.onerror = () => {
        setIsYorubaPlaying(false);
        toast.error("Yoruba stream error. You can download it directly for offline playback.");
      };
    } else {
      if (yorubaAudioRef.current.src !== yorubaAudio.streamUrl) {
        yorubaAudioRef.current.src = yorubaAudio.streamUrl;
      }
    }

    if (isYorubaPlaying) {
      yorubaAudioRef.current.pause();
      setIsYorubaPlaying(false);
    } else {
      yorubaAudioRef.current.play().then(() => {
        setIsYorubaPlaying(true);
      }).catch((e) => {
        console.warn("Yoruba audio play error:", e);
        toast.error("Audio playback error. Click download to save locally.");
      });
    }
    setShowYorubaBar(true);
  };

  const handleDownloadYorubaAudio = async () => {
    if (isDownloadingYoruba) return;
    setIsDownloadingYoruba(true);
    toast.info("Downloading Yoruba audio straight to local storage...");
    const res = await downloadYorubaAudioChapter(bookNum, chNum, (received, total) => setYorubaDownloadProgress(total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0), book?.name || "Genesis");
    setIsDownloadingYoruba(false);
    if (res.success) {
      toast.success("✓ Yoruba audio saved to local storage!");
      const refreshed = await lookupYorubaAudio(bookNum, chNum, book?.name || "Bibeli Mímọ́");
      setYorubaAudio(refreshed);
      if (yorubaAudioRef.current && refreshed.localBlobUrl) {
        yorubaAudioRef.current.src = refreshed.localBlobUrl;
      }
    } else {
      toast.error(res.error || "Failed to download Yoruba audio. Check the DaBible connection and browser download permissions.");
    }
  };

  // Save only the current chapter. Offline storage and deletion are chapter-scoped.
  const handleDownloadTranslation = async () => {
    if (isDownloading) return;
    if (!verses || verses.length === 0) {
      toast.error("This chapter is not loaded yet and cannot be saved offline.");
      return;
    }
    setIsDownloading(true);
    try {
      await saveOfflineChapter(translation, bNum, chNum, verses as OfflineVerse[]);
      setOfflineChapterStatus({ key: currentOfflineKey, downloaded: true });
      toast.success(`${book?.name ?? "Chapter"} ${chNum} saved for offline reading.`);
    } catch {
      toast.error("Could not save this chapter. Check available device storage and try again.");
    } finally {
      setIsDownloading(false);
    }
  };

  const handleDeleteCurrentChapter = async () => {
    try {
      await deleteOfflineChapter(translation, bNum, chNum);
      setOfflineChapterStatus({ key: currentOfflineKey, downloaded: false });
      toast.success("The saved chapter was removed from this device.");
    } catch {
      toast.error("Could not remove the saved chapter. Please try again.");
    }
  };

  // Highlight actions
  const handleSetHighlight = (verseNum: number, colorId: string) => {
    const next = { ...highlights };
    if (next[verseNum] === colorId) {
      delete next[verseNum];
    } else {
      next[verseNum] = colorId;
    }
    setHighlights(next);
    localStorage.setItem(`highlights:${bNum}:${chNum}`, JSON.stringify(next));
  };

  // Share action
  const handleShare = (text: string, reference: string) => {
    const shareText = `"${text}" — ${reference} (${translationLabel})`;
    if (navigator.share) {
      navigator.share({
        title: reference,
        text: shareText,
      });
    } else {
      navigator.clipboard.writeText(shareText);
      toast.success("Copied scripture to clipboard!");
    }
  };

  const maxChapter = chaptersList && chaptersList.length > 0 ? Math.max(...chaptersList) : (book?.chapters ?? 0);
  const hasNextChapter = chNum < maxChapter;
  const hasPrevChapter = chNum > 1;

  const fontSizeClasses = {
    sm: "text-sm",
    md: "text-base",
    lg: "text-lg",
  };

  const verseNumberSize = {
    sm: "text-[10px]",
    md: "text-xs",
    lg: "text-sm",
  };

  return (
    <div className="max-w-4xl mx-auto pb-16">
      {/* Sticky Header */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#0c0c0f]/95 backdrop-blur-xl border-b border-zinc-200 dark:border-zinc-800 px-4 py-2.5 shadow-xs transition-colors">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <button
              onClick={() => navigate(`/bible/${bNum}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`)}
              className="w-8 h-8 flex items-center justify-center rounded-xl hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors text-zinc-700 dark:text-zinc-300"
              title="Back to chapters"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <div className="flex items-center gap-1.5">
                <h1 className="font-bold text-zinc-900 dark:text-zinc-50 text-sm leading-tight">
                  {book?.name ?? "Bible"}
                </h1>
                <span className="text-zinc-400 dark:text-zinc-500 text-xs">Ch. {chNum}</span>
              </div>
              <p className="text-[10px] text-amber-600 dark:text-amber-400 font-bold tracking-wide">
                {translationLabel} Translation
              </p>
            </div>
          </div>

          {/* Right-side action buttons */}
          <div className="flex items-center gap-1.5">
            {/* Mark as Read Completion Action */}
            <button
              onClick={markChapterAsRead}
              disabled={isChapterCompleted}
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                isChapterCompleted
                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                  : "bg-amber-500 hover:bg-amber-600 text-white shadow-xs"
              }`}
              title="Mark this chapter as completed for reading progress & Sunday School"
            >
              <Check className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{isChapterCompleted ? "Completed" : "Mark Read"}</span>
            </button>

            {/* AI Study Guide Trigger */}
            <button
              onClick={() => {
                const firstVerse = verses?.[0];
                setAiStudyVerse({
                  scripture: `${book?.name ?? "Bible"} ${chNum}`,
                  text: firstVerse ? firstVerse.text : "",
                });
                setIsAiStudyModalOpen(true);
              }}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-400/40 rounded-xl text-xs font-semibold text-amber-700 dark:text-amber-300 transition-colors shadow-xs"
              title="Open AI Spiritual Study Guide"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 fill-current" />
              <span className="hidden sm:inline">AI Study</span>
            </button>

            <button
              onClick={() => setIsTranslationModalOpen(true)}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 border border-amber-200/60 rounded-xl text-xs font-bold text-amber-800 transition-colors shadow-xs"
              title="Choose another Bible translation"
            >
              <Globe className="w-3.5 h-3.5 text-amber-600" />
              <span>{translation === "DABIBLE_YO" ? "Yorùbá" : translation}</span>
            </button>

            {/* Offline Download Action */}
            <button
              onClick={handleDownloadTranslation}
              disabled={isDownloading}
              className={`p-1.5 rounded-xl border transition-colors ${
                isCurrentTranslationDownloaded
                  ? "bg-emerald-50 border-emerald-200 text-emerald-600"
                  : "bg-white hover:bg-gray-50 border-gray-200 text-gray-500"
              }`}
              title={
                isCurrentTranslationDownloaded
                  ? "Saved offline (Click to re-sync)"
                  : "Download for offline reading"
              }
            >
              {isDownloading ? (
                <Loader2 className="w-4 h-4 animate-spin text-amber-500" />
              ) : isCurrentTranslationDownloaded ? (
                <Check className="w-4 h-4" />
              ) : (
                <Download className="w-4 h-4" />
              )}
            </button>

            {/* Audio Narration Trigger */}
            <button
              onClick={handleToggleAudio}
              className={`p-1.5 rounded-xl border transition-colors ${
                isPlayingAudio
                  ? "bg-amber-500 border-amber-600 text-white shadow-sm"
                  : "bg-white hover:bg-gray-50 border-gray-200 text-gray-600"
              }`}
              title={isPlayingAudio ? "Pause/Resume narration" : "Listen to chapter"}
            >
              <Volume2 className="w-4 h-4" />
            </button>

            {/* Yoruba Audio (DaBible / Bibeli Mímọ́) */}
            <button
              onClick={handleToggleYorubaAudio}
              className={`px-2 py-1 rounded-xl border text-[11px] font-semibold flex items-center gap-1 transition-colors ${
                isYorubaPlaying
                  ? "bg-amber-600 border-amber-700 text-white shadow-sm"
                  : "bg-white hover:bg-amber-50 border-gray-200 text-amber-700"
              }`}
              title="DaBible Yorùbá Audio Bible"
            >
              <Music className="w-3.5 h-3.5" />
              <span>Yorùbá</span>
              {yorubaAudio?.isDownloaded && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" title="Offline audio saved" />
              )}
            </button>

            {/* Font Size Toggle */}
            <button
              onClick={() =>
                setFontSize((s) => (s === "sm" ? "md" : s === "md" ? "lg" : "sm"))
              }
              className="w-8 h-8 flex items-center justify-center rounded-xl hover:bg-gray-100 transition-colors text-gray-600"
              title="Adjust font size"
            >
              <Type className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Audio Floating Bar (when active) */}
        {isPlayingAudio && (
          <div className="mt-2 pt-2 border-t border-gray-100 flex items-center justify-between text-xs animate-in fade-in slide-in-from-top-1">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
              <span className="text-gray-600 font-medium text-[11px]">
                {isAudioPaused ? "Audio Paused" : `Reading Verse ${activeNarratedVerse ?? 1}...`}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                onClick={handleToggleAudio}
                className="p-1 rounded bg-gray-100 hover:bg-gray-200 text-gray-700"
              >
                {isAudioPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              </button>
              <button
                onClick={handleSpeedCycle}
                className="px-1.5 py-0.5 rounded bg-gray-100 hover:bg-gray-200 text-[10px] font-bold text-gray-700"
              >
                {audioSpeed}x
              </button>
              <button
                onClick={handleStopAudio}
                className="p-1 rounded bg-gray-100 hover:bg-red-50 hover:text-red-600 text-gray-500"
                title="Stop narration"
              >
                <VolumeX className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Yoruba DaBible Floating Audio Bar */}
        {showYorubaBar && (
          <div className="mt-2 pt-2 border-t border-amber-100 bg-amber-50/70 -mx-4 px-4 py-2 flex items-center justify-between text-xs animate-in fade-in">
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${isYorubaPlaying ? "bg-emerald-500 animate-ping" : "bg-amber-400"}`} />
              <div className="flex flex-col">
                <span className="text-gray-900 font-medium text-[11px]">
                  Bibeli Mímọ́ (Yorùbá) — Orí {chNum}
                </span>
                <span className="text-[10px] text-gray-500">
                  {isDownloadingYoruba ? `Downloading from DaBible${yorubaDownloadProgress ? ` — ${yorubaDownloadProgress}%` : "…"}` : yorubaAudio?.isDownloaded ? `✓ Saved offline (${Math.max(1, Math.round((yorubaAudio.sizeBytes ?? 0) / 1024))} KB)` : "Streaming directly from DaBible"}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleToggleYorubaAudio}
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium text-[11px] flex items-center gap-1"
              >
                {isYorubaPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isYorubaPlaying ? "Pause" : "Play"}</span>
              </button>

              <button
                onClick={handleDownloadYorubaAudio}
                disabled={isDownloadingYoruba || yorubaAudio?.isDownloaded}
                className={`p-1.5 rounded-lg border transition-colors ${
                  yorubaAudio?.isDownloaded
                    ? "bg-emerald-100 border-emerald-300 text-emerald-700"
                    : "bg-white hover:bg-gray-100 border-gray-200 text-gray-700"
                }`}
                title={yorubaAudio?.isDownloaded ? "Saved to local storage" : "Download Yoruba audio for offline listening"}
              >
                {isDownloadingYoruba ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
                ) : yorubaAudio?.isDownloaded ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
              </button>

              <button
                onClick={async () => {
                  if (yorubaAudioRef.current) yorubaAudioRef.current.pause();
                  setIsYorubaPlaying(false);
                  await deleteDownloadedYorubaAudio(bookNum, chNum);
                  const refreshed = await lookupYorubaAudio(bookNum, chNum, book?.name || "Genesis");
                  setYorubaAudio(refreshed);
                  toast.success("Downloaded chapter audio deleted from this browser.");
                }}
                disabled={!yorubaAudio?.isDownloaded || isDownloadingYoruba}
                className="p-1.5 rounded-lg border border-gray-200 bg-white text-gray-500 hover:text-red-600 disabled:opacity-40"
                title="Delete this downloaded chapter"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => {
                  if (yorubaAudioRef.current) yorubaAudioRef.current.pause();
                  setIsYorubaPlaying(false);
                  setShowYorubaBar(false);
                }}
                className="p-1 rounded text-gray-400 hover:text-gray-600"
                title="Close Yoruba player"
              >
                <VolumeX className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Verses Container */}
      <div ref={verseContainerRef} className="px-4 py-6 space-y-1">
        {isLoading ? (
          <div className="space-y-4 pt-4">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="flex gap-3 animate-pulse">
                <div className="w-6 h-5 bg-gray-100 rounded flex-shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 bg-gray-100 rounded w-full" />
                  <div className="h-4 bg-gray-100 rounded w-5/6" />
                </div>
              </div>
            ))}
          </div>
        ) : verses && verses.length > 0 ? (
          <div className={`${fontSizeClasses[fontSize]} leading-relaxed space-y-1.5 font-serif`}>
            {verses.map((verse) => {
              const isSelected = selectedVerse === verse.verse;
              const isNarrated = activeNarratedVerse === verse.verse;
              const userColorId = highlights[verse.verse];
              const highlightStyle = HIGHLIGHT_COLORS.find((c) => c.id === userColorId);

              return (
                <div
                  key={verse.id || `${verse.bookNumber}-${verse.chapter}-${verse.verse}`}
                  id={`verse-${verse.verse}`}
                  onClick={() => setSelectedVerse(isSelected ? null : verse.verse)}
                  className={`group relative rounded-xl px-2.5 py-2 transition-all cursor-pointer border ${
                    isNarrated
                      ? "bg-amber-100/90 border-amber-300 ring-2 ring-amber-400 shadow-sm"
                      : highlightStyle
                      ? `${highlightStyle.bg} border`
                      : isSelected
                      ? "bg-amber-50/70 border-amber-200"
                      : "border-transparent hover:bg-gray-50/80"
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <sup
                      className={`${verseNumberSize[fontSize]} text-amber-600 font-bold mt-1 flex-shrink-0 font-sans`}
                    >
                      {verse.verse}
                    </sup>
                    <span className="text-gray-800 flex-1">{verse.text}</span>
                  </div>

                  {/* Context Actions toolbar on click */}
                  {isSelected && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="mt-2 pt-2 border-t border-gray-200/50 flex flex-wrap items-center justify-between gap-2 text-xs font-sans animate-in fade-in slide-in-from-top-1"
                    >
                      {/* Highlight color picker */}
                      <div className="flex items-center gap-1.5">
                        <Highlighter className="w-3.5 h-3.5 text-gray-400 mr-0.5" />
                        {HIGHLIGHT_COLORS.map((col) => (
                          <button
                            key={col.id}
                            onClick={() => handleSetHighlight(verse.verse, col.id)}
                            className={`w-5 h-5 rounded-full border transition-transform ${
                              col.bg
                            } ${
                              userColorId === col.id
                                ? "scale-125 ring-2 ring-gray-600 shadow-xs"
                                : "hover:scale-110"
                            }`}
                          />
                        ))}
                      </div>

                      {/* Action buttons */}
                      <div className="flex items-center gap-1 ml-auto">
                        <button
                          onClick={() => {
                            setAiStudyVerse({
                              scripture: `${book?.name} ${chNum}:${verse.verse}`,
                              text: verse.text,
                            });
                            setIsAiStudyModalOpen(true);
                          }}
                          className="flex items-center gap-1 px-2 py-1 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-400/30 rounded-lg text-amber-700 dark:text-amber-300 text-[11px] font-medium transition-colors"
                          title="AI Spiritual Explanation"
                        >
                          <Sparkles className="w-3 h-3 text-amber-600 dark:text-amber-400 fill-current" />
                          Explain
                        </button>

                        <button
                          onClick={() => setCompareVerseNumber(verse.verse)}
                          className="flex items-center gap-1 px-2 py-1 bg-white hover:bg-gray-100 border border-gray-200 rounded-lg text-gray-700 text-[11px] font-medium transition-colors"
                          title="Compare across versions"
                        >
                          <Columns className="w-3 h-3 text-amber-600" />
                          Compare
                        </button>

                        <button
                          onClick={() =>
                            handleShare(verse.text, `${book?.name} ${chNum}:${verse.verse}`)
                          }
                          className="flex items-center gap-1 px-2 py-1 bg-white hover:bg-gray-100 border border-gray-200 rounded-lg text-gray-700 text-[11px] font-medium transition-colors"
                          title="Share scripture"
                        >
                          <Share2 className="w-3 h-3 text-amber-600" />
                          Share
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-center py-16 px-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-500 flex items-center justify-center mx-auto mb-3">
              <Globe className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-bold text-gray-800 mb-1">
              {translation === "DABIBLE_YO" && daBibleError
                ? "Yorùbá text is temporarily unavailable"
                : isVersesError
                  ? "This translation could not be loaded"
                  : `Chapter not found in ${translationLabel}`}
            </h3>
            <p className="text-xs text-gray-500 max-w-xs mx-auto mb-4">
              {translation === "DABIBLE_YO" && daBibleError
                ? "DaBible could not load this chapter. Check your connection and try again, or choose another translation."
                : isVersesError
                  ? "The Bible service could not retrieve this chapter. Your saved offline copy, if available, remains usable. Please retry."
                  : "This chapter is not available in the selected translation. Try another version or check your internet connection."}
            </p>
            {translation === "DABIBLE_YO" && daBibleError ? (
              <button
                onClick={() => {
                  void refetchDaBible();
                }}
                className="px-4 py-2 mb-2 border border-amber-300 text-amber-800 rounded-xl text-xs font-semibold hover:bg-amber-50 transition-colors"
              >
                Retry Yorùbá text
              </button>
            ) : isVersesError ? (
              <button onClick={() => void refetchVerses()} className="px-4 py-2 mb-2 border border-amber-300 text-amber-800 rounded-xl text-xs font-semibold hover:bg-amber-50 transition-colors">
                Retry translation
              </button>
            ) : null}
            <button
              onClick={() => handleSelectTranslation("KJV")}
              className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-semibold shadow-sm transition-colors"
            >
              Switch to KJV
            </button>
          </div>
        )}

        {/* Chapter Navigation Footer */}
        <div className="flex items-center justify-between pt-8 pb-6 border-t border-gray-100 mt-8">
          {hasPrevChapter ? (
            <button
              onClick={() => navigate(`/bible/${bNum}/${chNum - 1}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`)}
              className="flex items-center gap-1.5 px-4 py-2 bg-white border border-gray-200 rounded-xl text-xs font-medium text-gray-700 hover:bg-gray-50 hover:border-gray-300 transition-colors shadow-xs"
            >
              <ChevronLeft className="w-4 h-4" />
              Chapter {chNum - 1}
            </button>
          ) : (
            <div />
          )}

          {hasNextChapter ? (
            <button
              onClick={() => navigate(`/bible/${bNum}/${chNum + 1}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`)}
              className="flex items-center gap-1.5 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-semibold transition-colors shadow-sm"
            >
              Chapter {chNum + 1}
              <ChevronRight className="w-4 h-4" />
            </button>
          ) : (
            <div />
          )}
        </div>
      </div>

      {/* Translation Picker Modal */}
      <TranslationSelectorModal
        isOpen={isTranslationModalOpen}
        onClose={() => setIsTranslationModalOpen(false)}
        currentTranslation={translation}
        currentChapterDownloaded={isCurrentTranslationDownloaded}
        onDeleteCurrentChapter={handleDeleteCurrentChapter}
        onSelectTranslation={handleSelectTranslation}
        onStartDownload={handleDownloadTranslation}
      />

      {/* Compare Verses Modal */}
      {compareVerseNumber !== null && (
        <CompareVersesModal
          isOpen={compareVerseNumber !== null}
          onClose={() => setCompareVerseNumber(null)}
          bookName={book?.name ?? "Scripture"}
          bookNumber={bookNum}
          chapter={chNum}
          verse={compareVerseNumber}
        />
      )}

      {/* AI Spiritual Study Modal */}
      <AiStudyModal
        isOpen={isAiStudyModalOpen}
        onClose={() => setIsAiStudyModalOpen(false)}
        scripture={aiStudyVerse?.scripture ?? `${book?.name ?? "Scripture"} ${chNum}`}
        verseText={aiStudyVerse?.text ?? (verses?.[0]?.text ?? "")}
      />
    </div>
  );
}
