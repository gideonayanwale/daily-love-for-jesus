import AsyncStorage from '@react-native-async-storage/async-storage';
import { BIBLE_BOOKS, MobileVerse } from './bibleApi';
import { getApiBaseUrl } from './api-client';

const STORAGE_KEY_PREFIX = '@dailylove_bible_ch:';
const METADATA_KEY_PREFIX = '@dailylove_bible_meta:';

export interface DownloadProgress {
  completedChapters: number;
  totalChapters: number;
  percentage: number;
  status: 'idle' | 'downloading' | 'completed' | 'error';
  currentBookName?: string;
}

/**
 * Key format: @dailylove_bible_ch:KJV:1:1
 */
function makeChapterKey(translation: string, bookNumber: number, chapter: number): string {
  return `${STORAGE_KEY_PREFIX}${translation.toUpperCase()}:${bookNumber}:${chapter}`;
}

function makeMetaKey(translation: string): string {
  return `${METADATA_KEY_PREFIX}${translation.toUpperCase()}`;
}

/**
 * Save verses for a single chapter into local AsyncStorage
 */
export async function saveOfflineChapter(
  translation: string,
  bookNumber: number,
  chapter: number,
  verses: MobileVerse[]
): Promise<boolean> {
  try {
    if (!Array.isArray(verses) || verses.length === 0) return false;
    const key = makeChapterKey(translation, bookNumber, chapter);
    await AsyncStorage.setItem(key, JSON.stringify(verses));
    const persisted = await AsyncStorage.getItem(key);
    if (!persisted) return false;
    const parsed = JSON.parse(persisted) as MobileVerse[];
    return Array.isArray(parsed) && parsed.length === verses.length;
  } catch (err) {
    console.warn(`[MobileStorage] Failed to save chapter ${bookNumber}:${chapter}`, err);
    return false;
  }
}

/**
 * Retrieve verses for a chapter from local AsyncStorage
 */
export async function getOfflineChapter(
  translation: string,
  bookNumber: number,
  chapter: number
): Promise<MobileVerse[] | null> {
  try {
    const key = makeChapterKey(translation, bookNumber, chapter);
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as MobileVerse[];
  } catch {
    return null;
  }
}

/**
 * Check if a specific chapter is stored in local storage
 */
export async function isChapterDownloaded(
  translation: string,
  bookNumber: number,
  chapter: number
): Promise<boolean> {
  try {
    const key = makeChapterKey(translation, bookNumber, chapter);
    const raw = await AsyncStorage.getItem(key);
    return raw !== null;
  } catch {
    return false;
  }
}

/**
 * Check if an entire translation has been downloaded to local storage
 */
export async function isVersionDownloaded(translation: string): Promise<boolean> {
  try {
    const keys = new Set(await AsyncStorage.getAllKeys());
    const trans = translation.toUpperCase();
    if (!keys.has(makeMetaKey(trans))) return false;
    for (const book of BIBLE_BOOKS) {
      for (let chapter = 1; chapter <= book.chapters; chapter++) {
        if (!keys.has(makeChapterKey(trans, book.id, chapter))) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Mark translation metadata as downloaded
 */
export async function markVersionDownloaded(
  translation: string,
  metadata?: { downloadedAt: number; totalChapters?: number }
): Promise<boolean> {
  try {
    const key = makeMetaKey(translation);
    const value = JSON.stringify(metadata ?? { downloadedAt: Date.now() });
    await AsyncStorage.setItem(key, value);
    return (await AsyncStorage.getItem(key)) === value;
  } catch (err) {
    console.warn('[MobileStorage] Failed to mark version downloaded', err);
    return false;
  }
}

/**
 * Download a whole book into local storage
 */
export async function downloadBook(
  translation: string,
  bookNumber: number,
  totalChapters: number,
  onProgress?: (completed: number, total: number) => void
): Promise<{ success: boolean; errors: number }> {
  let completed = 0;
  let errors = 0;
  const trans = translation.toUpperCase();

  for (let ch = 1; ch <= totalChapters; ch++) {
    try {
      const url = `https://bolls.life/get-chapter/${trans}/${bookNumber}/${ch}/`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = (await res.json()) as Array<{ pk: number; verse: number; text: string }>;
      const verses: MobileVerse[] = rows.map((r) => ({
        id: r.pk,
        bookNumber,
        chapter: ch,
        verse: r.verse,
        text: r.text.replace(/<[^>]*>/g, '').trim(),
        translation: trans,
      }));
      const saved = await saveOfflineChapter(trans, bookNumber, ch, verses);
      if (!saved) throw new Error(`Could not persist chapter ${bookNumber}:${ch}`);
      completed++;
    } catch {
      errors++;
    }
    onProgress?.(completed, totalChapters);
  }

  return { success: errors === 0, errors };
}

/**
 * Download an entire whole Bible translation (all 66 books, 1,189 chapters) straight into local storage!
 */
export async function downloadWholeVersion(
  translation: string,
  onProgress?: (progress: DownloadProgress) => void
): Promise<{ success: boolean; completedChapters: number; totalChapters: number }> {
  const trans = translation.toUpperCase();
  if (trans === 'NIV') throw new Error('NIV is not currently supported.');
  if (trans !== 'KJV' && trans !== 'OYCB') throw new Error('Offline downloads are currently supported for KJV and OYCB only. Other editions must use their authorized provider.');
  const totalChapters = BIBLE_BOOKS.reduce((acc, b) => acc + b.chapters, 0);
  let completedChapters = 0;
  let failedChapters = 0;
  let consecutiveFailures = 0;
  const apiUrl = getApiBaseUrl().replace(/\/+$/, '');
  const health = await fetch(`${apiUrl}/api/sync/health`);
  if (!health.ok) throw new Error(`Bible backend health check failed: HTTP ${health.status}`);

  downloadLoop: for (const book of BIBLE_BOOKS) {
    for (let ch = 1; ch <= book.chapters; ch++) {
      let chapterAvailable = false;
      try {
        let verses = await getOfflineChapter(trans, book.id, ch);
        if (!verses?.length) {
          let lastError: Error | null = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const response = await fetch(
                `${apiUrl}/api/bible/verses?bookNumber=${book.id}&chapter=${ch}&translation=${trans}`,
                { headers: { Accept: 'application/json' } }
              );
              if (!response.ok) throw new Error(`Bible backend returned HTTP ${response.status}`);
              const rows = (await response.json()) as Array<{ id?: number; pk?: number; verse: number; text: string }>;
              if (!Array.isArray(rows) || rows.length === 0) throw new Error(`No verses returned for ${trans} ${book.name} ${ch}`);
              verses = rows.map((row) => ({
                id: row.id ?? row.pk ?? book.id * 100000 + ch * 1000 + row.verse,
                bookNumber: book.id,
                chapter: ch,
                verse: row.verse,
                text: String(row.text ?? '').replace(/<[^>]*>/g, '').trim(),
                translation: trans,
              })).filter((row) => row.text.length > 0);
              if (!verses.length) throw new Error('The chapter response contained no readable verse text.');
              const saved = await saveOfflineChapter(trans, book.id, ch, verses);
              if (!saved) throw new Error(`Could not persist ${trans} ${book.name} ${ch}`);
              const persisted = await getOfflineChapter(trans, book.id, ch);
              if (!persisted || persisted.length !== verses.length) {
                throw new Error(`Could not verify local storage for ${trans} ${book.name} ${ch}`);
              }
              verses = persisted;
              break;
            } catch (error) {
              // A response is not a completed chapter until its local write is verified.
              verses = null;
              lastError = error instanceof Error ? error : new Error('Chapter download failed');
              if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
            }
          }
          if (!verses?.length) throw lastError ?? new Error('Chapter download failed');
        }
        chapterAvailable = Array.isArray(verses) && verses.length > 0;
        if (!chapterAvailable) throw new Error(`No verified offline copy for ${trans} ${book.name} ${ch}`);
      } catch (error) {
        failedChapters++;
        consecutiveFailures++;
        console.warn(`[MobileStorage] Error downloading ${trans} ${book.name} ${ch}:`, error);
      }
      if (chapterAvailable) {
        consecutiveFailures = 0;
        completedChapters++;
      }
      if (consecutiveFailures >= 3) break downloadLoop;
      onProgress?.({
        completedChapters,
        totalChapters,
        percentage: Math.round((completedChapters / totalChapters) * 100),
        status: 'downloading',
        currentBookName: `${book.name} ${ch}`,
      });
    }
  }

  const chaptersComplete = failedChapters === 0 && completedChapters === totalChapters;
  const metadataSaved = chaptersComplete
    ? await markVersionDownloaded(trans, { downloadedAt: Date.now(), totalChapters: completedChapters })
    : false;
  const success = chaptersComplete && metadataSaved;
  onProgress?.({
    completedChapters,
    totalChapters,
    percentage: Math.round((completedChapters / totalChapters) * 100),
    status: success ? 'completed' : 'error',
    currentBookName: success ? undefined : failedChapters > 0
      ? `${failedChapters} chapters need retry`
      : 'Could not save download metadata',
  });
  return { success, completedChapters, totalChapters };
}

/**
 * List all downloaded version codes stored locally
 */
export async function getDownloadedVersions(): Promise<string[]> {
  try {
    const keys = new Set(await AsyncStorage.getAllKeys());
    const metaKeys = [...keys].filter((key) => key.startsWith(METADATA_KEY_PREFIX));
    const translations: string[] = [];
    for (const metaKey of metaKeys) {
      const translation = metaKey.replace(METADATA_KEY_PREFIX, '');
      let complete = true;
      for (const book of BIBLE_BOOKS) {
        for (let chapter = 1; chapter <= book.chapters; chapter++) {
          if (!keys.has(makeChapterKey(translation, book.id, chapter))) {
            complete = false;
            break;
          }
        }
        if (!complete) break;
      }
      if (complete) translations.push(translation);
    }
    return translations;
  } catch {
    return [];
  }
}
