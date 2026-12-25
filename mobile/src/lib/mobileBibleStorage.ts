import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import { BIBLE_BOOKS, MobileVerse } from './bibleApi';

const STORAGE_KEY_PREFIX = '@dailylove_bible_ch:';
const METADATA_KEY_PREFIX = '@dailylove_bible_meta:';
const BIBLE_FILES_DIRECTORY = `${FileSystem.documentDirectory ?? ''}bible-offline/`;

function makeChapterFilePath(translation: string, bookNumber: number, chapter: number): string {
  const safeTranslation = translation.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return `${BIBLE_FILES_DIRECTORY}${safeTranslation}_${bookNumber}_${chapter}.json`;
}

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
): Promise<void> {
  try {
    if (FileSystem.documentDirectory) {
      await FileSystem.makeDirectoryAsync(BIBLE_FILES_DIRECTORY, { intermediates: true });
      await FileSystem.writeAsStringAsync(
        makeChapterFilePath(translation, bookNumber, chapter),
        JSON.stringify(verses),
      );
      return;
    }
    // Fallback for environments where the document directory is unavailable.
    await AsyncStorage.setItem(makeChapterKey(translation, bookNumber, chapter), JSON.stringify(verses));
  } catch (err) {
    console.warn(`[MobileStorage] Failed to save chapter ${bookNumber}:${chapter}`, err);
    throw err;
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
    if (FileSystem.documentDirectory) {
      const path = makeChapterFilePath(translation, bookNumber, chapter);
      const info = await FileSystem.getInfoAsync(path);
      if (info.exists) {
        const raw = await FileSystem.readAsStringAsync(path);
        return JSON.parse(raw) as MobileVerse[];
      }
    }
    // Read legacy AsyncStorage chapters so existing downloads remain available after upgrade.
    const legacyRaw = await AsyncStorage.getItem(makeChapterKey(translation, bookNumber, chapter));
    return legacyRaw ? JSON.parse(legacyRaw) as MobileVerse[] : null;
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
    if (FileSystem.documentDirectory) {
      const info = await FileSystem.getInfoAsync(makeChapterFilePath(translation, bookNumber, chapter));
      if (info.exists) return true;
    }
    return (await AsyncStorage.getItem(makeChapterKey(translation, bookNumber, chapter))) !== null;
  } catch {
    return false;
  }
}

/**
 * Check if an entire translation has been downloaded to local storage
 */
export async function isVersionDownloaded(translation: string): Promise<boolean> {
  try {
    const key = makeMetaKey(translation);
    const meta = await AsyncStorage.getItem(key);
    return meta !== null;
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
): Promise<void> {
  try {
    const key = makeMetaKey(translation);
    await AsyncStorage.setItem(
      key,
      JSON.stringify(metadata ?? { downloadedAt: Date.now() })
    );
  } catch (err) {
    console.warn('[MobileStorage] Failed to mark version downloaded', err);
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
      await saveOfflineChapter(trans, bookNumber, ch, verses);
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
  const totalChapters = BIBLE_BOOKS.reduce((acc, book) => acc + book.chapters, 0);
  const backendUrl = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000';
  let completedChapters = 0;
  let failedChapters = 0;

  for (const book of BIBLE_BOOKS) {
    for (let chapter = 1; chapter <= book.chapters; chapter += 1) {
      try {
        if (!(await isChapterDownloaded(trans, book.id, chapter))) {
          const url = `${backendUrl}/api/bible/verses?bookNumber=${book.id}&chapter=${chapter}&translation=${trans}`;
          let rows: Array<{ id?: number; pk?: number; verse: number; text: string }> = [];
          try {
            const response = await fetch(url, { headers: { Accept: 'application/json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json();
            if (!Array.isArray(payload) || payload.length === 0) throw new Error('The backend returned an empty chapter.');
            rows = payload;
          } catch (backendError) {
            // KJV is public domain and can use its configured provider if our API is unavailable.
            // OYCB must never fall back to a different Yoruba edition.
            if (trans !== 'KJV') throw backendError;
            const providerResponse = await fetch(`https://bolls.life/get-chapter/KJV/${book.id}/${chapter}/`);
            if (!providerResponse.ok) throw new Error(`Backend unavailable; KJV provider returned HTTP ${providerResponse.status}`);
            const providerRows = await providerResponse.json();
            if (!Array.isArray(providerRows) || providerRows.length === 0) throw new Error('The KJV provider returned an empty chapter.');
            rows = providerRows;
          }
          const verses: MobileVerse[] = rows.map((row: any) => ({
            id: row.id ?? row.pk,
            bookNumber: book.id,
            chapter,
            verse: row.verse,
            text: String(row.text ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim(),
            translation: trans,
          }));
          if (verses.some((verse) => !verse.verse || !verse.text)) throw new Error('The source returned an invalid verse.');
          await saveOfflineChapter(trans, book.id, chapter, verses);
          const saved = await getOfflineChapter(trans, book.id, chapter);
          if (!saved || saved.length !== verses.length) throw new Error('Local verification failed.');
        }
        completedChapters += 1;
      } catch (error) {
        failedChapters += 1;
        console.warn(`[MobileStorage] Failed ${trans} ${book.name} ${chapter}:`, error);
      }
      onProgress?.({
        completedChapters,
        totalChapters,
        percentage: Math.round(((completedChapters + failedChapters) / totalChapters) * 100),
        status: 'downloading',
        currentBookName: `${book.name} ${chapter}`,
      });
    }
  }

  const success = failedChapters === 0 && completedChapters === totalChapters;
  if (success) {
    await markVersionDownloaded(trans, { downloadedAt: Date.now(), totalChapters: completedChapters });
  }
  onProgress?.({
    completedChapters,
    totalChapters,
    percentage: Math.round((completedChapters / totalChapters) * 100),
    status: success ? 'completed' : 'error',
    currentBookName: success ? undefined : `${failedChapters} chapters need retry`,
  });
  return { success, completedChapters, totalChapters };
}

/**
 * List all downloaded version codes stored locally
 */
export async function getDownloadedVersions(): Promise<string[]> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const metaKeys = keys.filter((k) => k.startsWith(METADATA_KEY_PREFIX));
    return metaKeys.map((k) => k.replace(METADATA_KEY_PREFIX, ''));
  } catch {
    return [];
  }
}
