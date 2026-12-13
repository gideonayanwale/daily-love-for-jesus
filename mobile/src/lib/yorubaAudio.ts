// Backwards-compatible exports for the verified DaBible-only mobile audio service.
// This module no longer points at third-party mirrors or stores a fake "cached" marker.
import {
  lookupMobileDaBibleAudio,
  downloadMobileDaBibleAudio,
  deleteMobileDaBibleAudio,
  getDaBibleAudioUrl,
  listMobileDaBibleAudio,
  type MobileDaBibleAudio,
} from './dabibleAudio';

export type MobileYorubaAudioInfo = MobileDaBibleAudio;
export { getDaBibleAudioUrl, listMobileDaBibleAudio, deleteMobileDaBibleAudio };
export const lookupMobileYorubaAudio = lookupMobileDaBibleAudio;
export const isYorubaAudioSavedLocally = async (bookNumber: number, chapter: number): Promise<boolean> => {
  const info = await lookupMobileDaBibleAudio(bookNumber, chapter, 'Genesis');
  return info.isDownloaded;
};

/** Legacy name now performs a real file download instead of saving a "cached" flag. */
export async function saveYorubaAudioLocal(bookNumber: number, chapter: number, bookName = 'Genesis'): Promise<void> {
  const safeBookName = bookName === 'cached' ? 'Genesis' : bookName;
  await downloadMobileDaBibleAudio(bookNumber, chapter, safeBookName);
}
