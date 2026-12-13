// DaBible Yoruba audio integration. Audio is fetched from DaBible and stored only in this browser's IndexedDB.
const DB_NAME = "DailyLoveYorubaAudioDB";
const DB_VERSION = 2;
const AUDIO_STORE = "audio_chapters";
const META_STORE = "audio_metadata";
const AUDIO_ORIGIN = "https://developers.dabible.com";

const BOOK_SLUG_OVERRIDES: Record<string, string> = {
  "Song of Solomon": "Songs_Of_Solomon",
  "Songs of Solomon": "Songs_Of_Solomon",
};

function bookSlug(bookName: string): string {
  const name = bookName.trim();
  return BOOK_SLUG_OVERRIDES[name] ?? name.replace(/\s+/g, "_");
}

export function getYorubaAudioStreamUrls(_bookNumber: number, chapter: number, bookName = "Genesis"): string[] {
  const slug = bookSlug(bookName);
  const filename = `${slug}_${String(chapter).padStart(3, "0")}.mp3`;
  return [`${AUDIO_ORIGIN}/audio/yoruba/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`];
}

function openAudioDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB is not supported"));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(AUDIO_STORE)) db.createObjectStore(AUDIO_STORE);
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Audio storage upgrade is blocked by another open tab."));
  });
}

export interface YorubaAudioInfo {
  bookNumber: number;
  chapter: number;
  title: string;
  streamUrl: string;
  isDownloaded: boolean;
  localBlobUrl?: string;
  sizeBytes?: number;
}

export async function getDownloadedYorubaAudioBlob(bookNumber: number, chapter: number): Promise<Blob | null> {
  try {
    const db = await openAudioDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, "readonly");
      const request = tx.objectStore(AUDIO_STORE).get(`${bookNumber}:${chapter}`);
      request.onsuccess = () => resolve(request.result instanceof Blob ? request.result : null);
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    });
  } catch {
    return null;
  }
}

export async function isYorubaAudioDownloaded(bookNumber: number, chapter: number): Promise<boolean> {
  const blob = await getDownloadedYorubaAudioBlob(bookNumber, chapter);
  return !!blob && blob.size > 1024;
}

export async function lookupYorubaAudio(bookNumber: number, chapter: number, bookName = "Genesis"): Promise<YorubaAudioInfo> {
  const blob = await getDownloadedYorubaAudioBlob(bookNumber, chapter);
  const localBlobUrl = blob ? URL.createObjectURL(blob) : undefined;
  return {
    bookNumber,
    chapter,
    title: `${bookName} ${chapter} (Yorùbá audio)`,
    streamUrl: localBlobUrl ?? getYorubaAudioStreamUrls(bookNumber, chapter, bookName)[0],
    isDownloaded: !!blob,
    localBlobUrl,
    sizeBytes: blob?.size,
  };
}

export async function downloadYorubaAudioChapter(
  bookNumber: number,
  chapter: number,
  onProgress?: (receivedBytes: number, totalBytes: number) => void,
  bookName = "Genesis",
): Promise<{ success: boolean; blob?: Blob; error?: string }> {
  const url = getYorubaAudioStreamUrls(bookNumber, chapter, bookName)[0];
  try {
    // CORS permission is required because the browser must read the MP3 bytes to save them in IndexedDB.
    const response = await fetch(url, { method: "GET", mode: "cors", headers: { Accept: "audio/mpeg, audio/*;q=0.9" } });
    if (!response.ok) throw new Error(`DaBible returned HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) throw new Error("DaBible returned a web page instead of an audio file.");
    const total = Number(response.headers.get("content-length") ?? 0);
    let blob: Blob;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: ArrayBuffer[] = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const copy = new Uint8Array(value.byteLength);
          copy.set(value);
          chunks.push(copy.buffer);
          received += copy.byteLength;
          onProgress?.(received, total);
        }
      }
      blob = new Blob(chunks, { type: contentType || "audio/mpeg" });
    } else {
      blob = await response.blob();
      onProgress?.(blob.size, total || blob.size);
    }
    if (blob.size < 1024 || blob.type.includes("text")) throw new Error("The returned file is empty, incomplete or not audio.");
    const signature = new Uint8Array(await blob.slice(0, 3).arrayBuffer());
    const hasId3Header = signature[0] === 0x49 && signature[1] === 0x44 && signature[2] === 0x33;
    const hasMpegFrameHeader = signature[0] === 0xff && (signature[1] & 0xe0) === 0xe0;
    if (!hasId3Header && !hasMpegFrameHeader) throw new Error("DaBible's response does not contain a recognisable MP3 audio stream.");
    const db = await openAudioDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([AUDIO_STORE, META_STORE], "readwrite");
      tx.objectStore(AUDIO_STORE).put(blob, `${bookNumber}:${chapter}`);
      tx.objectStore(META_STORE).put({ bookNumber, chapter, bookName, sizeBytes: blob.size, downloadedAt: Date.now(), source: url }, `${bookNumber}:${chapter}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("Audio storage transaction aborted."));
    });
    db.close();
    return { success: true, blob };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Audio download failed." };
  }
}

export async function deleteDownloadedYorubaAudio(bookNumber: number, chapter: number): Promise<void> {
  const db = await openAudioDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([AUDIO_STORE, META_STORE], "readwrite");
    tx.objectStore(AUDIO_STORE).delete(`${bookNumber}:${chapter}`);
    tx.objectStore(META_STORE).delete(`${bookNumber}:${chapter}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function listDownloadedYorubaAudio(): Promise<Array<{ bookNumber: number; chapter: number; bookName: string; sizeBytes: number; downloadedAt: number }>> {
  const db = await openAudioDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(META_STORE, "readonly");
    const request = tx.objectStore(META_STORE).getAll();
    request.onsuccess = () => resolve((request.result ?? []) as Array<{ bookNumber: number; chapter: number; bookName: string; sizeBytes: number; downloadedAt: number }>);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
  });
}

export async function getYorubaAudioStorageUsage(): Promise<number> {
  try {
    if (navigator.storage?.estimate) return (await navigator.storage.estimate()).usage ?? 0;
  } catch { /* Storage estimates are optional. */ }
  return 0;
}
