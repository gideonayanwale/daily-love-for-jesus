import type { MobileVerse } from "./bibleApi";

export type DaBibleLanguage = "en" | "yo";

const ORIGIN = "https://developers.dabible.com";
const BOOK_OVERRIDES: Record<string, string> = {
  "Song of Solomon": "Songs_of_Solomon",
  "Songs of Solomon": "Songs_of_Solomon",
};

export function getDaBibleBookSlug(bookName: string): string {
  const name = bookName.trim();
  return BOOK_OVERRIDES[name] ?? name.replace(/\s+/g, "_");
}

export function getDaBibleTextUrl(bookName: string, chapter: number, language: DaBibleLanguage): string {
  const slug = getDaBibleBookSlug(bookName);
  const filename = `${slug}_${String(chapter).padStart(3, "0")}${language === "en" ? "_en" : ""}.txt`;
  return `${ORIGIN}/bible/${encodeURIComponent(slug)}/${encodeURIComponent(filename)}`;
}

export function parseDaBibleChapter(raw: string, bookNumber: number, chapter: number, language: DaBibleLanguage): MobileVerse[] {
  const verses: MobileVerse[] = [];
  for (const line of raw.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const match = line.trim().match(/^(\d{1,3})\s+(.+)$/);
    if (!match) continue;
    const verse = Number(match[1]);
    if (!Number.isSafeInteger(verse) || verse < 1) continue;
    verses.push({
      id: bookNumber * 100000 + chapter * 1000 + verse,
      bookNumber,
      chapter,
      verse,
      text: match[2].trim(),
      translation: language === "yo" ? "DABIBLE_YO" : "DABIBLE_EN",
    });
  }
  return verses;
}

export async function fetchDaBibleChapter(bookName: string, bookNumber: number, chapter: number, language: DaBibleLanguage): Promise<MobileVerse[]> {
  const response = await fetch(getDaBibleTextUrl(bookName, chapter, language));
  if (!response.ok) throw new Error(`DaBible text request failed (${response.status})`);
  const verses = parseDaBibleChapter(await response.text(), bookNumber, chapter, language);
  if (!verses.length) throw new Error("DaBible returned an empty or unrecognised chapter.");
  return verses;
}
