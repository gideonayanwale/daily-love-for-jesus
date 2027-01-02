import { getDurableKeys, getDurableValue, removeDurableValue, setDurableValue } from './durableStorage';
import * as FileSystem from 'expo-file-system';

const STORAGE_PREFIX = '@dailylove_dabible_audio:';
const AUDIO_DIRECTORY = FileSystem.documentDirectory ? `${FileSystem.documentDirectory}dabible-audio/` : null;
const BOOK_OVERRIDES: Record<string, string> = {
  'Song of Solomon': 'Songs_Of_Solomon',
  'Songs of Solomon': 'Songs_Of_Solomon',
};

export interface MobileDaBibleAudio {
  bookNumber: number;
  chapter: number;
  bookName: string;
  remoteUrl: string;
  localUri?: string;
  isDownloaded: boolean;
  sizeBytes?: number;
}

function slug(bookName: string): string {
  const name = bookName.trim();
  return BOOK_OVERRIDES[name] ?? name.replace(/\s+/g, '_');
}

export function getDaBibleAudioUrl(bookName: string, chapter: number): string {
  const name = slug(bookName);
  const filename = `${name}_${String(chapter).padStart(3, '0')}.mp3`;
  return `https://developers.dabible.com/audio/yoruba/${encodeURIComponent(name)}/${encodeURIComponent(filename)}`;
}

function localFileUri(bookNumber: number, chapter: number): string {
  if (!AUDIO_DIRECTORY) throw new Error('Device application storage is unavailable.');
  return `${AUDIO_DIRECTORY}${bookNumber}_${String(chapter).padStart(3, '0')}.mp3`;
}

async function ensureDirectory(): Promise<void> {
  if (!AUDIO_DIRECTORY) throw new Error('Device application storage is unavailable.');
  const info = await FileSystem.getInfoAsync(AUDIO_DIRECTORY);
  if (!info.exists) await FileSystem.makeDirectoryAsync(AUDIO_DIRECTORY, { intermediates: true });
}

export async function lookupMobileDaBibleAudio(bookNumber: number, chapter: number, bookName: string): Promise<MobileDaBibleAudio> {
  const remoteUrl = getDaBibleAudioUrl(bookName, chapter);
  const uri = localFileUri(bookNumber, chapter);
  const info = await FileSystem.getInfoAsync(uri);
  const sizeBytes = "size" in info && typeof info.size === "number" ? info.size : undefined;
  const isDownloaded = info.exists && !info.isDirectory && (sizeBytes ?? 0) > 1024;
  if (isDownloaded) {
    await setDurableValue(`${STORAGE_PREFIX}${bookNumber}:${chapter}`, JSON.stringify({ bookNumber, chapter, bookName, uri, sizeBytes, downloadedAt: Date.now() }));
  } else {
    await removeDurableValue(`${STORAGE_PREFIX}${bookNumber}:${chapter}`);
  }
  return { bookNumber, chapter, bookName, remoteUrl, localUri: isDownloaded ? uri : undefined, isDownloaded, sizeBytes };
}

export async function downloadMobileDaBibleAudio(
  bookNumber: number,
  chapter: number,
  bookName: string,
  onProgress?: (received: number, total: number) => void,
): Promise<MobileDaBibleAudio> {
  await ensureDirectory();
  const remoteUrl = getDaBibleAudioUrl(bookName, chapter);
  const destination = localFileUri(bookNumber, chapter);
  const resumable = FileSystem.createDownloadResumable(
    remoteUrl,
    destination,
    {},
    (progress) => onProgress?.(progress.totalBytesWritten, progress.totalBytesExpectedToWrite),
  );
  const result = await resumable.downloadAsync();
  if (!result?.uri) throw new Error('DaBible did not return a completed audio download.');
  if (result.status < 200 || result.status >= 300) {
    await FileSystem.deleteAsync(result.uri, { idempotent: true });
    throw new Error(`DaBible returned HTTP ${result.status} for this audio chapter.`);
  }
  const info = await FileSystem.getInfoAsync(result.uri);
  const sizeBytes = "size" in info && typeof info.size === "number" ? info.size : undefined;
  if (!info.exists || info.isDirectory || (sizeBytes ?? 0) < 1024) {
    await FileSystem.deleteAsync(result.uri, { idempotent: true });
    throw new Error('The downloaded file is empty or incomplete.');
  }
  const metadata = { bookNumber, chapter, bookName, uri: result.uri, sizeBytes, downloadedAt: Date.now(), source: remoteUrl };
  await setDurableValue(`${STORAGE_PREFIX}${bookNumber}:${chapter}`, JSON.stringify(metadata));
  await pruneMobileDaBibleAudio(100);
  return { bookNumber, chapter, bookName, remoteUrl, localUri: result.uri, isDownloaded: true, sizeBytes };
}

export async function deleteMobileDaBibleAudio(bookNumber: number, chapter: number): Promise<void> {
  const key = `${STORAGE_PREFIX}${bookNumber}:${chapter}`;
  const raw = await getDurableValue(key);
  const fallbackUri = localFileUri(bookNumber, chapter);
  if (raw) {
    try {
      const metadata = JSON.parse(raw) as { uri?: string };
      if (metadata.uri) await FileSystem.deleteAsync(metadata.uri, { idempotent: true });
    } finally {
      await removeDurableValue(key);
    }
  } else {
    await FileSystem.deleteAsync(fallbackUri, { idempotent: true });
  }
}

export async function listMobileDaBibleAudio(): Promise<Array<{ bookNumber: number; chapter: number; bookName: string; uri: string; sizeBytes: number; downloadedAt: number }>> {
  const audioKeys = await getDurableKeys(STORAGE_PREFIX);
  const entries = await Promise.all(audioKeys.map(async (key) => [key, await getDurableValue(key)] as const));
  const output = [];
  for (const [, raw] of entries) {
    if (!raw) continue;
    try {
      const item = JSON.parse(raw);
      const info = await FileSystem.getInfoAsync(item.uri);
      const sizeBytes = "size" in info && typeof info.size === "number" ? info.size : item.sizeBytes ?? 0;
      if (info.exists && !info.isDirectory) output.push({ ...item, sizeBytes });
    } catch { /* Ignore invalid or externally deleted files. */ }
  }
  return output;
}


/** Remove older audio files from this device only; server audio is untouched. */
export async function pruneMobileDaBibleAudio(keep = 100): Promise<{ removed: number; bytesFreed: number }> {
  const keys = await getDurableKeys(STORAGE_PREFIX);
  const entries: Array<{ key: string; uri: string; downloadedAt: number; sizeBytes: number }> = [];
  for (const key of keys) {
    const raw = await getDurableValue(key);
    if (!raw) continue;
    try {
      const value = JSON.parse(raw) as { uri?: string; downloadedAt?: number; sizeBytes?: number };
      if (value.uri) entries.push({
        key, uri: value.uri, downloadedAt: value.downloadedAt ?? 0, sizeBytes: value.sizeBytes ?? 0,
      });
    } catch {
      // Leave a file alone when its metadata cannot be safely interpreted.
    }
  }
  entries.sort((a, b) => b.downloadedAt - a.downloadedAt);
  let removed = 0;
  let bytesFreed = 0;
  for (const entry of entries.slice(Math.max(0, keep))) {
    await FileSystem.deleteAsync(entry.uri, { idempotent: true }).catch(() => undefined);
    await removeDurableValue(entry.key);
    removed++;
    bytesFreed += entry.sizeBytes;
  }
  return { removed, bytesFreed };
}
