export interface BibleTranslationInfo {
  shortName: string;
  fullName: string;
  language: string;
  isPopular?: boolean;
  code?: string;
  deliveryMode?: "local" | "external" | "provider";
  externalUrl?: string | null;
  license?: string | null;
  publisher?: string | null;
  publicationYear?: number | null;
  attribution?: string | null;
}

export interface VerseResult {
  id: number;
  bookNumber: number;
  chapter: number;
  verse: number;
  text: string;
  translation?: string;
}

export interface BollsRawVerse {
  pk: number;
  verse: number;
  text: string;
}

// Curated list of high-priority popular translations for fast picker UI
export const POPULAR_TRANSLATIONS: BibleTranslationInfo[] = [
  // English
  { shortName: "KJV", fullName: "King James Version (1769)", language: "English", isPopular: true },
  { shortName: "NKJV", fullName: "New King James Version (1982)", language: "English", isPopular: true },
  { shortName: "ESV", fullName: "English Standard Version (2016)", language: "English", isPopular: true },
  { shortName: "NLT", fullName: "New Living Translation (2015)", language: "English", isPopular: true },
  { shortName: "WEB", fullName: "World English Bible", language: "English", isPopular: true },
  { shortName: "AMP", fullName: "Amplified Bible (2015)", language: "English", isPopular: true },
  { shortName: "ASV", fullName: "American Standard Version (1901)", language: "English", isPopular: false },
  { shortName: "BBE", fullName: "Bible in Basic English", language: "English", isPopular: false },
  { shortName: "YLT", fullName: "Young's Literal Translation", language: "English", isPopular: false },
  // Spanish
  { shortName: "RV1960", fullName: "Reina-Valera 1960", language: "Spanish Español", isPopular: true },
  { shortName: "NVI", fullName: "Nueva Versión Internacional", language: "Spanish Español", isPopular: true },
  { shortName: "LBLA", fullName: "La Biblia de las Américas", language: "Spanish Español", isPopular: false },
  // French
  { shortName: "FRLSG", fullName: "Bible Segond 1910", language: "French Français", isPopular: true },
  { shortName: "BDS", fullName: "La Bible du Semeur", language: "French Français", isPopular: true },
  // Portuguese
  { shortName: "ARC09", fullName: "Almeida Revista e Corrigida 2009", language: "Portuguese", isPopular: true },
  { shortName: "NVIPT", fullName: "Nova Versão Internacional", language: "Portuguese", isPopular: true },
  // African Languages
  { shortName: "SUV", fullName: "Swahili Union Version (1997)", language: "Swahili Kiswahili", isPopular: true },
  // German
  { shortName: "LUT", fullName: "Luther Bibel (1912)", language: "German Deutsch", isPopular: true },
  { shortName: "S00", fullName: "Schlachter 2000", language: "German Deutsch", isPopular: false },
  // Chinese
  { shortName: "CUV", fullName: "Chinese Union (Traditional) 和合本", language: "Chinese 中文", isPopular: true },
  { shortName: "CUNPS", fullName: "Chinese Union (Simplified) 简体", language: "Chinese 中文", isPopular: true },
  // Russian
  { shortName: "SYNOD", fullName: "русский Синодальный Перевод", language: "Russian русский", isPopular: true },
  // Arabic
  { shortName: "NAV", fullName: "كتاب الحياة (Book of Life)", language: "Arabic العربية", isPopular: true },
  { shortName: "BMYO", fullName: "Bíbélì Mímọ́ ní Èdè Yorùbá Òde-Òní (Biblica, 2017)", language: "Yorùbá", isPopular: true, code: "OYCB", deliveryMode: "local", license: "CC BY-SA 4.0" },
  { shortName: "DaBible", fullName: "Yoruba Bible (DaBible)", language: "Yorùbá", isPopular: true, code: "DABIBLE_YO", deliveryMode: "provider", externalUrl: "https://dabible.com" },
  { shortName: "YBCV", fullName: "Bibeli Mimọ — Crowther Edition with Section Headings", language: "Yorùbá", isPopular: true, code: "YBCV", deliveryMode: "external", externalUrl: "https://www.bible.com/versions/2754-ybcv-bibeli-mim%E1%BB%8D" },
  { shortName: "YCE", fullName: "Yoruba Bible (Bible Society of Nigeria, 2010)", language: "Yorùbá", isPopular: true, code: "YCE", deliveryMode: "external", externalUrl: "https://www.bible.com/versions/207-yce-yoruba-bible" },
  { shortName: "YOROLD", fullName: "Old Yoruba Bible — Bibeli Memo (Crowther line)", language: "Yorùbá", isPopular: true, code: "YOROLD", deliveryMode: "external", externalUrl: "https://archive.org/download/YOROLD_DBS_HS/Yoruba-%281900%29-Bible-%28Bibeli-Memo%29.pdf", license: "Public Domain" },
  { shortName: "YORBS", fullName: "Yoruba 1960 Edition — BIBELI MIMỌ", language: "Yorùbá", isPopular: false, code: "YORBS", deliveryMode: "external", externalUrl: "https://arc.dbs.org/data/scripture/YORUBS/index.html" },
  { shortName: "YORBS", fullName: "Yoruba 1960 Edition — BIBELI MIMỌ", language: "Yorùbá", isPopular: false, code: "YORBS", deliveryMode: "external", externalUrl: "https://arc.dbs.org/data/scripture/YORUBS/index.html" },
  { shortName: "YOR1969", fullName: "Bibeli Mimo — United Bible Societies corrected 1969 edition", language: "Yorùbá", isPopular: true, code: "YOR1969", deliveryMode: "external", externalUrl: "https://www.churchofjesuschrist.org/study/manual/translations-and-downloads/languages/yoruba?lang=eng", license: "Publisher terms not verified" },
  { shortName: "YOR1980", fullName: "Bibeli Yoruba Atọ́ka — Yoruba Reference Bible (1980)", language: "Yorùbá", isPopular: false, code: "YOR1980", deliveryMode: "external", externalUrl: "https://arc.dbs.org/data/scripture/YORYBA/", license: "Copyright KAYBAL Bible Mission; online access only" },
  { shortName: "BM2004", fullName: "The Bible in Yoruba — Bibeli Mimọ (2004)", language: "Yorùbá", isPopular: false, code: "YORBSN", deliveryMode: "external", externalUrl: "https://arc.dbs.org/data/scripture/YORBSN/index.html", license: "Reserved" },
];

class BibleService {
  private chapterCache = new Map<string, { data: VerseResult[]; expiresAt: number }>();
  private translationsCache: BibleTranslationInfo[] | null = null;
  private translationsCacheExpiresAt = 0;
  private readonly CACHE_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours cache

  /**
   * Clean Strong's tags like <S>1234</S> and extra whitespaces from text
   */
  public cleanVerseText(raw: string): string {
    if (!raw) return "";
    return raw
      .replace(/<S>\d+<\/S>/gi, "")
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /**
   * Get all supported languages and translations from Bolls Life API
   */
  public async getTranslations(): Promise<BibleTranslationInfo[]> {
    const now = Date.now();
    if (this.translationsCache && now < this.translationsCacheExpiresAt) {
      return this.translationsCache;
    }

    try {
      const res = await fetch("https://bolls.life/static/bolls/app/views/languages.json", {
        headers: { "User-Agent": "DailyLoveForJesus/1.0" },
      });
      if (!res.ok) {
        return POPULAR_TRANSLATIONS;
      }
      const data = (await res.json()) as Array<{
        language: string;
        translations: Array<{ short_name: string; full_name: string }>;
      }>;

      const results: BibleTranslationInfo[] = [];
      const popularSet = new Set(POPULAR_TRANSLATIONS.map((t) => t.shortName.toUpperCase()));

      for (const langGroup of data) {
        for (const t of langGroup.translations) {
          if (t.short_name.toUpperCase() === "NIV") continue;
          const isPop = popularSet.has(t.short_name.toUpperCase());
          results.push({
            shortName: t.short_name,
            fullName: t.full_name,
            language: langGroup.language,
            isPopular: isPop,
          });
        }
      }

      this.translationsCache = results;
      this.translationsCacheExpiresAt = now + this.CACHE_TTL_MS;
      return results;
    } catch {
      return POPULAR_TRANSLATIONS;
    }
  }

  /**
   * Get verses for a specific translation, book number (1-66), and chapter
   */
  public async getChapter(
    translation: string,
    bookNumber: number,
    chapter: number
  ): Promise<VerseResult[]> {
    const normTranslation = (translation || "KJV").toUpperCase();
    if (normTranslation === "NIV") throw new Error("NIV is currently unavailable.");
    if (normTranslation === "NIV") throw new Error("NIV is currently unavailable.");
    const cacheKey = `${normTranslation}:${bookNumber}:${chapter}`;
    const now = Date.now();

    const cached = this.chapterCache.get(cacheKey);
    if (cached && now < cached.expiresAt) {
      return cached.data;
    }

    const url = `https://bolls.life/get-chapter/${normTranslation}/${bookNumber}/${chapter}/`;
    const res = await fetch(url, {
      headers: { "User-Agent": "DailyLoveForJesus/1.0" },
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch chapter from Bible API: HTTP ${res.status}`);
    }

    const rows = (await res.json()) as BollsRawVerse[];
    const verses: VerseResult[] = rows.map((r) => ({
      id: r.pk,
      bookNumber,
      chapter,
      verse: r.verse,
      text: this.cleanVerseText(r.text),
      translation: normTranslation,
    }));

    this.chapterCache.set(cacheKey, {
      data: verses,
      expiresAt: now + this.CACHE_TTL_MS,
    });

    return verses;
  }

  /**
   * Compare a single verse across multiple translations (e.g. KJV, NIV, ESV, WEB)
   */
  public async compareVerse(
    bookNumber: number,
    chapter: number,
    verseNumber: number,
    translations: string[]
  ): Promise<Array<{ translation: string; text: string; fullName?: string }>> {
    const versions = translations && translations.length > 0 ? translations.filter((code) => code.toUpperCase() !== "NIV") : ["KJV", "WEB", "ESV"];
    const results = await Promise.allSettled(
      versions.map(async (trans) => {
        const chapterVerses = await this.getChapter(trans, bookNumber, chapter);
        const match = chapterVerses.find((v) => v.verse === verseNumber);
        const popularMeta = POPULAR_TRANSLATIONS.find(
          (t) => t.shortName.toUpperCase() === trans.toUpperCase()
        );
        return {
          translation: trans.toUpperCase(),
          text: match?.text ?? "Verse not found in this translation",
          fullName: popularMeta?.fullName,
        };
      })
    );

    const output: Array<{ translation: string; text: string; fullName?: string }> = [];
    for (const r of results) {
      if (r.status === "fulfilled") {
        output.push(r.value);
      }
    }
    return output;
  }


  /**
   * Search within a specific translation
   */
  public async search(translation: string, query: string): Promise<VerseResult[]> {
    const normTranslation = (translation || "KJV").toUpperCase();
    if (normTranslation === "NIV") throw new Error("NIV is currently unavailable.");
    const url = `https://bolls.life/search/${normTranslation}/?search=${encodeURIComponent(query)}`;

    const res = await fetch(url, {
      headers: { "User-Agent": "DailyLoveForJesus/1.0" },
    });

    if (!res.ok) {
      return [];
    }

    const rows = (await res.json()) as Array<{
      pk: number;
      book: number;
      chapter: number;
      verse: number;
      text: string;
    }>;

    return rows.slice(0, 50).map((r) => ({
      id: r.pk,
      bookNumber: r.book,
      chapter: r.chapter,
      verse: r.verse,
      text: this.cleanVerseText(r.text),
      translation: normTranslation,
    }));
  }
}

export const bibleService = new BibleService();
