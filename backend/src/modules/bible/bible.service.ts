import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import * as schema from '@db/schema';
import { eq, and, sql, like } from 'drizzle-orm';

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
  bookName?: string;
}

export const POPULAR_TRANSLATIONS: BibleTranslationInfo[] = [
  { shortName: 'KJV', fullName: 'King James Version (1769)', language: 'English', isPopular: true },
  { shortName: 'NKJV', fullName: 'New King James Version (1982)', language: 'English', isPopular: true },
  { shortName: 'ESV', fullName: 'English Standard Version (2016)', language: 'English', isPopular: true },
  { shortName: 'NLT', fullName: 'New Living Translation (2015)', language: 'English', isPopular: true },
  { shortName: 'WEB', fullName: 'World English Bible', language: 'English', isPopular: true },
  { shortName: 'AMP', fullName: 'Amplified Bible (2015)', language: 'English', isPopular: true },
  { shortName: 'ASV', fullName: 'American Standard Version (1901)', language: 'English', isPopular: false },
  { shortName: 'BBE', fullName: 'Bible in Basic English', language: 'English', isPopular: false },
  { shortName: 'YLT', fullName: "Young's Literal Translation", language: 'English', isPopular: false },
  { shortName: 'RV1960', fullName: 'Reina-Valera 1960', language: 'Spanish Español', isPopular: true },
  { shortName: 'NVI', fullName: 'Nueva Versión Internacional', language: 'Spanish Español', isPopular: true },
  { shortName: 'LBLA', fullName: 'La Biblia de las Américas', language: 'Spanish Español', isPopular: false },
  { shortName: 'FRLSG', fullName: 'Bible Segond 1910', language: 'French Français', isPopular: true },
  { shortName: 'BDS', fullName: 'La Bible du Semeur', language: 'French Français', isPopular: true },
  { shortName: 'ARC09', fullName: 'Almeida Revista e Corrigida 2009', language: 'Portuguese', isPopular: true },
  { shortName: 'NVIPT', fullName: 'Nova Versão Internacional', language: 'Portuguese', isPopular: true },
  { shortName: 'SUV', fullName: 'Swahili Union Version (1997)', language: 'Swahili Kiswahili', isPopular: true },
  { shortName: 'LUT', fullName: 'Luther Bibel (1912)', language: 'German Deutsch', isPopular: true },
  { shortName: 'S00', fullName: 'Schlachter 2000', language: 'German Deutsch', isPopular: false },
  { shortName: 'CUV', fullName: 'Chinese Union (Traditional) 和合本', language: 'Chinese 中文', isPopular: true },
  { shortName: 'CUNPS', fullName: 'Chinese Union (Simplified) 简体', language: 'Chinese 中文', isPopular: true },
  { shortName: 'SYNOD', fullName: 'русский Синодальный Перевод', language: 'Russian русский', isPopular: true },
  { shortName: 'NAV', fullName: 'كتاب الحياة (Book of Life)', language: 'Arabic العربية', isPopular: true },
  { shortName: 'BMYO', fullName: 'Bíbélì Mímọ́ ní Èdè Yorùbá Òde-Òní (Biblica, 2017)', language: 'Yorùbá', isPopular: true, code: 'OYCB', deliveryMode: 'local', license: 'CC BY-SA 4.0' },
  { shortName: 'DaBible', fullName: 'Yoruba Bible (DaBible)', language: 'Yorùbá', isPopular: true, code: 'DABIBLE_YO', deliveryMode: 'provider', externalUrl: 'https://dabible.com' },
  { shortName: 'YBCV', fullName: 'Bibeli Mimọ — Crowther Edition with Section Headings', language: 'Yorùbá', isPopular: true, code: 'YBCV', deliveryMode: 'external', externalUrl: 'https://www.bible.com/versions/2754-ybcv-bibeli-mim%E1%BB%8D' },
  { shortName: 'YCE', fullName: 'Yoruba Bible (Bible Society of Nigeria, 2010)', language: 'Yorùbá', isPopular: true, code: 'YCE', deliveryMode: 'external', externalUrl: 'https://www.bible.com/versions/207-yce-yoruba-bible' },
  { shortName: 'YOROLD', fullName: 'Old Yoruba Bible — Bibeli Memo (Crowther line)', language: 'Yorùbá', isPopular: true, code: 'YOROLD', deliveryMode: 'external', externalUrl: 'https://archive.org/download/YOROLD_DBS_HS/Yoruba-%281900%29-Bible-%28Bibeli-Memo%29.pdf', license: 'Public Domain' },
  { shortName: 'YORBS', fullName: 'Yoruba 1960 Edition — BIBELI MIMỌ', language: 'Yorùbá', isPopular: false, code: 'YORBS', deliveryMode: 'external', externalUrl: 'https://arc.dbs.org/data/scripture/YORUBS/index.html' },
  { shortName: 'YOR1969', fullName: 'Bibeli Mimo — United Bible Societies corrected 1969 edition', language: 'Yorùbá', isPopular: true, code: 'YOR1969', deliveryMode: 'external', externalUrl: 'https://www.churchofjesuschrist.org/study/manual/translations-and-downloads/languages/yoruba?lang=eng', license: 'Publisher terms not verified' },
  { shortName: 'YOR1980', fullName: 'Bibeli Yoruba Atọ́ka — Yoruba Reference Bible (1980)', language: 'Yorùbá', isPopular: false, code: 'YOR1980', deliveryMode: 'external', externalUrl: 'https://arc.dbs.org/data/scripture/YORYBA/', license: 'Copyright KAYBAL Bible Mission; online access only' },
  { shortName: 'BM2004', fullName: 'The Bible in Yoruba — Bibeli Mimọ (2004)', language: 'Yorùbá', isPopular: false, code: 'YORBSN', deliveryMode: 'external', externalUrl: 'https://arc.dbs.org/data/scripture/YORBSN/index.html', license: 'Reserved' },
];

@Injectable()
export class BibleService {
  private readonly logger = new Logger(BibleService.name);
  private chapterCache = new Map<string, { data: VerseResult[]; expiresAt: number }>();
  private translationsCache: BibleTranslationInfo[] | null = null;
  private translationsCacheExpiresAt = 0;
  private readonly CACHE_TTL_MS = 1000 * 60 * 60 * 12;

  constructor(private readonly dbService: DatabaseService) {}

  public cleanVerseText(raw: string): string {
    if (!raw) return '';
    return raw
      .replace(/<S>\d+<\/S>/gi, '')
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private async getYorubaCatalog(): Promise<BibleTranslationInfo[]> {
    try {
      const db = this.dbService.getContentDb();
      const rows = await db
        .select()
        .from(schema.bibleTranslations)
        .where(and(
          eq(schema.bibleTranslations.languageCode, 'yor'),
          eq(schema.bibleTranslations.isActive, true),
        ))
        .orderBy(schema.bibleTranslations.sortOrder);
      return rows.map((row) => ({
        code: row.code,
        shortName: row.shortName,
        fullName: row.fullName,
        language: row.language,
        isPopular: row.isPopular,
        deliveryMode: row.deliveryMode as 'local' | 'external' | 'provider',
        externalUrl: row.externalUrl,
        license: row.license,
        publisher: row.publisher,
        publicationYear: row.publicationYear,
        attribution: row.attribution,
      }));
    } catch {
      return [];
    }
  }

  private mergeTranslations(
    catalog: BibleTranslationInfo[],
    providerTranslations: BibleTranslationInfo[],
  ): BibleTranslationInfo[] {
    const merged = new Map<string, BibleTranslationInfo>();
    const add = (item: BibleTranslationInfo) => {
      const aliases = [item.code, item.shortName]
        .filter((value): value is string => Boolean(value))
        .map((value) => value.toUpperCase());
      if (aliases.includes('NIV')) return;
      for (const alias of aliases) merged.set(alias, item);
    };
    for (const item of providerTranslations) add(item);
    for (const item of catalog) add(item);
    return [...new Set(merged.values())];
  }

  async getTranslations(): Promise<BibleTranslationInfo[]> {
    const now = Date.now();
    const catalog = await this.getYorubaCatalog();
    if (this.translationsCache && now < this.translationsCacheExpiresAt) {
      return this.mergeTranslations(catalog, this.translationsCache);
    }

    try {
      const res = await fetch('https://bolls.life/static/bolls/app/views/languages.json', {
        headers: { 'User-Agent': 'DailyLoveForJesus/1.0' },
      });
      if (!res.ok) return this.mergeTranslations(catalog, POPULAR_TRANSLATIONS);

      const data = (await res.json()) as Array<{
        language: string;
        translations: Array<{ short_name: string; full_name: string }>;
      }>;

      const results: BibleTranslationInfo[] = [];
      const popularSet = new Set(POPULAR_TRANSLATIONS.map((t) => t.shortName.toUpperCase()));
      for (const langGroup of data) {
        for (const t of langGroup.translations) {
          if (t.short_name.toUpperCase() === 'NIV') continue;
          results.push({
            shortName: t.short_name,
            fullName: t.full_name,
            language: langGroup.language,
            isPopular: popularSet.has(t.short_name.toUpperCase()),
          });
        }
      }

      this.translationsCache = results;
      this.translationsCacheExpiresAt = now + this.CACHE_TTL_MS;
      return this.mergeTranslations(catalog, results);
    } catch {
      return this.mergeTranslations(catalog, POPULAR_TRANSLATIONS);
    }
  }

  getPopularTranslations(): BibleTranslationInfo[] {
    return POPULAR_TRANSLATIONS;
  }

  async getBooks() {
    const db = this.dbService.getContentDb();
    return db.select().from(schema.bibleBooks).orderBy(schema.bibleBooks.order);
  }

  async getBookById(id: number) {
    const db = this.dbService.getContentDb();
    const rows = await db
      .select()
      .from(schema.bibleBooks)
      .where(eq(schema.bibleBooks.id, id))
      .limit(1);
    return rows[0] ?? null;
  }

  async getChapters(bookNumber: number): Promise<number[]> {
    const db = this.dbService.getContentDb();
    try {
      const books = await db
        .select()
        .from(schema.bibleBooks)
        .where(eq(schema.bibleBooks.bookNumber, bookNumber))
        .limit(1);

      const book = books[0];
      if (book && book.chapters && book.chapters > 0) {
        return Array.from({ length: book.chapters }, (_, i) => i + 1);
      }

      const result = await db
        .select({ chapter: schema.bibleVerses.chapter })
        .from(schema.bibleVerses)
        .where(eq(schema.bibleVerses.bookNumber, bookNumber))
        .groupBy(schema.bibleVerses.chapter)
        .orderBy(schema.bibleVerses.chapter);

      return result.map((r: any) => r.chapter);
    } catch {
      return Array.from({ length: 50 }, (_, i) => i + 1);
    }
  }

  async getChapter(translation: string, bookNumber: number, chapter: number): Promise<VerseResult[]> {
    const normTranslation = (translation || 'KJV').toUpperCase();
    if (normTranslation === 'NIV') throw new Error('NIV is currently unavailable.');

    // Read any locally seeded translation (KJV and licensed Yoruba editions).
    try {
      const db = this.dbService.getContentDb();
      const rows = await db
        .select()
        .from(schema.bibleVerses)
        .where(and(
          eq(schema.bibleVerses.translation, normTranslation),
          eq(schema.bibleVerses.bookNumber, bookNumber),
          eq(schema.bibleVerses.chapter, chapter),
        ))
        .orderBy(schema.bibleVerses.verse);
      if (rows.length > 0) {
        return rows.map((row) => ({
          id: row.id,
          bookNumber: row.bookNumber,
          chapter: row.chapter,
          verse: row.verse,
          text: row.text,
          translation: normTranslation,
        }));
      }

      const catalog = await db
        .select()
        .from(schema.bibleTranslations)
        .where(eq(schema.bibleTranslations.code, normTranslation))
        .limit(1);
      if (catalog[0]?.deliveryMode === 'local') {
        throw new Error(`Translation ${normTranslation} is marked for local reading but has not been seeded yet.`);
      }
      if (catalog[0] && catalog[0].deliveryMode !== 'local') {
        throw new Error(`Translation ${normTranslation} must be opened through its listed online/provider reader.`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('has not been seeded')) throw error;
      if (error instanceof Error && error.message.includes('online/provider reader')) throw error;
      // For KJV and provider translations, continue to the configured API fallback.
    }

    if (normTranslation === 'DABIBLE_YO') {
      throw new Error('DaBible Yoruba content is fetched by the reader directly from its provider.');
    }

    const cacheKey = `${normTranslation}:${bookNumber}:${chapter}`;
    const now = Date.now();
    const cached = this.chapterCache.get(cacheKey);
    if (cached && now < cached.expiresAt) {
      return cached.data;
    }

    const url = `https://bolls.life/get-chapter/${normTranslation}/${bookNumber}/${chapter}/`;
    const res = await fetch(url, { headers: { 'User-Agent': 'DailyLoveForJesus/1.0' } });

    if (!res.ok) {
      throw new Error(`Failed to fetch chapter from Bible API: HTTP ${res.status}`);
    }

    const rows = (await res.json()) as Array<{ pk: number; verse: number; text: string }>;
    const verses: VerseResult[] = rows.map((r) => ({
      id: r.pk,
      bookNumber,
      chapter,
      verse: r.verse,
      text: this.cleanVerseText(r.text),
      translation: normTranslation,
    }));

    this.chapterCache.set(cacheKey, { data: verses, expiresAt: now + this.CACHE_TTL_MS });
    return verses;
  }

  async getVerse(translation: string, bookNumber: number, chapter: number, verse: number): Promise<VerseResult | null> {
    const verses = await this.getChapter(translation, bookNumber, chapter);
    return verses.find((v) => v.verse === verse) ?? null;
  }

  async compareVerse(
    bookNumber: number,
    chapter: number,
    verse: number,
    translations: string[] = ['KJV', 'WEB', 'ESV'],
  ) {
    const requestedVersions = translations && translations.length > 0
      ? translations
      : ['KJV', 'WEB', 'ESV'];
    const selectedVersions = [...new Set(
      requestedVersions.map((code) => code.toUpperCase()).filter((code) => code !== 'NIV'),
    )];
    const versions = selectedVersions.length > 0 ? selectedVersions : ['KJV', 'WEB', 'ESV'];
    let db: ReturnType<DatabaseService["getContentDb"]> | null = null;
    try {
      db = this.dbService.getContentDb();
    } catch {
      // A missing content DB must not prevent provider-backed verse comparison.
    }
    const results = await Promise.allSettled(
      versions.map(async (trans) => {
        const translation = trans.toUpperCase();
        if (db) {
          try {
            const localRows = await db
              .select({ text: schema.bibleVerses.text })
            .from(schema.bibleVerses)
            .where(and(
              eq(schema.bibleVerses.translation, translation),
              eq(schema.bibleVerses.bookNumber, bookNumber),
              eq(schema.bibleVerses.chapter, chapter),
              eq(schema.bibleVerses.verse, verse),
            ))
            .limit(1);
            if (localRows[0]) {
              const popularMeta = POPULAR_TRANSLATIONS.find(
                (item) => (item.code ?? item.shortName).toUpperCase() === translation,
              );
              return {
                translation,
                text: localRows[0].text,
                fullName: popularMeta?.fullName,
              };
            }
          } catch {
            // Fall back to the online provider if the local content database is unavailable.
          }
        }

        const chapterVerses = await this.getChapter(translation, bookNumber, chapter);
        const match = chapterVerses.find((v) => v.verse === verse);
        const popularMeta = POPULAR_TRANSLATIONS.find(
          (item) => (item.code ?? item.shortName).toUpperCase() === translation,
        );
        return {
          translation,
          text: match?.text ?? 'Verse not found in this translation',
          fullName: popularMeta?.fullName,
        };
      }),
    );

    const output: Array<{ translation: string; text: string; fullName?: string }> = [];
    for (const result of results) {
      if (result.status === 'fulfilled') output.push(result.value);
    }
    return output;
  }

  async search(translation: string, query: string): Promise<VerseResult[]> {
    const normTranslation = (translation || 'KJV').toUpperCase();
    if (normTranslation === 'NIV') throw new Error('NIV is currently unavailable.');

    try {
      const db = this.dbService.getContentDb();
      const rows = await db
        .select({
          id: schema.bibleVerses.id,
          bookNumber: schema.bibleVerses.bookNumber,
          chapter: schema.bibleVerses.chapter,
          verse: schema.bibleVerses.verse,
          text: schema.bibleVerses.text,
        })
        .from(schema.bibleVerses)
        .where(and(
          eq(schema.bibleVerses.translation, normTranslation),
          like(schema.bibleVerses.text, `%${query}%`),
        ))
        .limit(50);
      if (rows.length > 0) {
        return rows.map((row) => ({ ...row, translation: normTranslation }));
      }

      const catalog = await db
        .select()
        .from(schema.bibleTranslations)
        .where(eq(schema.bibleTranslations.code, normTranslation))
        .limit(1);
      if (catalog[0]) return [];
    } catch {
      // Fall back to the configured provider.
    }

    const url = `https://bolls.life/search/${normTranslation}/?search=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'DailyLoveForJesus/1.0' } });
    if (!res.ok) return [];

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

  async getRandomVerse(translation: string = 'KJV'): Promise<VerseResult> {
    const db = this.dbService.getContentDb();
    const normTranslation = (translation || 'KJV').toUpperCase();
    try {
      const rows = await db
        .select()
        .from(schema.bibleVerses)
        .where(eq(schema.bibleVerses.translation, normTranslation))
        .orderBy(sql`RANDOM()`)
        .limit(1);

      if (rows.length > 0) {
        const books = await db
          .select()
          .from(schema.bibleBooks)
          .where(eq(schema.bibleBooks.bookNumber, rows[0].bookNumber))
          .limit(1);

        return {
          id: rows[0].id,
          bookNumber: rows[0].bookNumber,
          chapter: rows[0].chapter,
          verse: rows[0].verse,
          text: rows[0].text,
          bookName: books[0]?.name ?? 'Scripture',
          translation: normTranslation,
        };
      }
    } catch {
      // Fallback
    }

    // Default John 3:16
    const verses = await this.getChapter(translation, 43, 3);
    const j16 = verses.find((v) => v.verse === 16);
    return {
      id: 43003016,
      bookNumber: 43,
      chapter: 3,
      verse: 16,
      text: j16?.text ?? 'For God so loved the world, that he gave his only begotten Son...',
      bookName: 'John',
      translation,
    };
  }
}
