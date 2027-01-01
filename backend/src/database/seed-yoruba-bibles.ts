import 'dotenv/config';
import { inflateRawSync } from 'node:zlib';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

type ZipEntry = { name: string; data: Buffer };
type VerseRow = {
  translation: string;
  bookId: number;
  bookNumber: number;
  chapter: number;
  verse: number;
  text: string;
};

const BIBLE_BOOK_CODES: Record<string, number> = {
  GEN: 1, EXO: 2, LEV: 3, NUM: 4, DEU: 5, JOS: 6, JDG: 7, RUT: 8,
  '1SA': 9, '2SA': 10, '1KI': 11, '2KI': 12, '1CH': 13, '2CH': 14,
  EZR: 15, NEH: 16, EST: 17, JOB: 18, PSA: 19, PRO: 20, ECC: 21,
  SNG: 22, ISA: 23, JER: 24, LAM: 25, EZK: 26, DAN: 27, HOS: 28,
  JOL: 29, AMO: 30, OBA: 31, JON: 32, MIC: 33, NAM: 34, HAB: 35,
  ZEP: 36, HAG: 37, ZEC: 38, MAL: 39, MAT: 40, MRK: 41, LUK: 42,
  JHN: 43, ACT: 44, ROM: 45, '1CO': 46, '2CO': 47, GAL: 48,
  EPH: 49, PHP: 50, COL: 51, '1TH': 52, '2TH': 53, '1TI': 54,
  '2TI': 55, TIT: 56, PHM: 57, HEB: 58, JAS: 59, '1PE': 60,
  '2PE': 61, '1JN': 62, '2JN': 63, '3JN': 64, JUD: 65, REV: 66,
};

const YORUBA_CATALOG: schema.InsertBibleTranslation[] = [
  {
    code: 'OYCB',
    shortName: 'BMYO',
    fullName: 'Bíbélì Mímọ́ ní Èdè Yorùbá Òde-Òní',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'Biblica, Inc.',
    publicationYear: 2017,
    license: 'CC BY-SA 4.0',
    attribution: 'Biblica® Open Yoruba Contemporary Bible™; Copyright © 2009, 2017 Biblica, Inc.; licensed under CC BY-SA 4.0.',
    sourceUrl: 'https://ebible.org/find/details.php?id=yor',
    licenseUrl: 'https://ebible.org/yor/copyright.htm',
    externalUrl: 'https://www.bible.com/bible/911/GEN.1.BMYO',
    deliveryMode: 'external',
    isPopular: true,
    isActive: true,
    sortOrder: 10,
  },
  {
    code: 'DABIBLE_YO',
    shortName: 'DaBible',
    fullName: 'Yoruba Bible (DaBible)',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'DaBible',
    license: 'Provider terms; third-party redistribution permission not verified',
    attribution: 'DaBible remains the source of its Yoruba text and audio.',
    sourceUrl: 'https://developers.dabible.com',
    externalUrl: 'https://dabible.com',
    deliveryMode: 'provider',
    isPopular: true,
    isActive: true,
    sortOrder: 20,
  },
  {
    code: 'YBCV',
    shortName: 'YBCV',
    fullName: 'Bibeli Mimọ — Crowther Edition with Section Headings',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'Bible Society of Nigeria',
    publicationYear: 2012,
    license: 'Copyright © 2012 The Bible Society of Nigeria; redistribution permission required',
    attribution: 'Yoruba Bible 1884 Edition (Crowther) with Section Headings; Bible Society of Nigeria.',
    sourceUrl: 'https://www.bible.com/versions/2754-ybcv-bibeli-mim%E1%BB%8D',
    externalUrl: 'https://www.bible.com/versions/2754-ybcv-bibeli-mim%E1%BB%8D',
    deliveryMode: 'external',
    isPopular: true,
    isActive: true,
    sortOrder: 30,
  },
  {
    code: 'YCE',
    shortName: 'YCE',
    fullName: 'Yoruba Bible (Bible Society of Nigeria, 2010)',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'Bible Society of Nigeria',
    publicationYear: 2010,
    license: 'Copyright/redistribution terms require publisher confirmation',
    attribution: 'Yoruba Bible published by the Bible Society of Nigeria in 2010.',
    sourceUrl: 'https://www.bible.com/versions/207-yce-yoruba-bible',
    externalUrl: 'https://www.bible.com/versions/207-yce-yoruba-bible',
    deliveryMode: 'external',
    isPopular: true,
    isActive: true,
    sortOrder: 40,
  },
  {
    code: 'YOROLD',
    shortName: 'YOROLD',
    fullName: 'Old Yoruba Bible — Bibeli Memo (Crowther line)',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'Church Missionary Society / British and Foreign Bible Society',
    publicationYear: 1884,
    license: 'Public Domain',
    attribution: 'Old Yoruba Bible (Bibeli Memo), Crowther line; completed 1884. Public domain.',
    sourceUrl: 'https://arc.dbs.org/data/scripture/YOROLD/index.html',
    externalUrl: 'https://archive.org/download/YOROLD_DBS_HS/Yoruba-%281900%29-Bible-%28Bibeli-Memo%29.pdf',
    deliveryMode: 'external',
    isPopular: true,
    isActive: true,
    sortOrder: 50,
  },
  {
    code: 'YORBS',
    shortName: 'YORBS',
    fullName: 'Yoruba 1960 Edition — BIBELI MIMỌ',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'United Bible Societies',
    publicationYear: 1960,
    license: 'Publisher terms not verified',
    attribution: 'Yoruba 1960 Edition in the Crowther line.',
    sourceUrl: 'https://arc.dbs.org/data/scripture/YORUBS/index.html',
    externalUrl: 'https://arc.dbs.org/data/scripture/YORUBS/index.html',
    deliveryMode: 'external',
    isPopular: false,
    isActive: true,
    sortOrder: 60,
  },
  {
    code: 'YOR1969',
    shortName: 'YOR1969',
    fullName: 'Bibeli Mimo — United Bible Societies corrected 1969 edition',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'United Bible Societies',
    publicationYear: 1969,
    license: 'Publisher terms not verified; external reading only',
    attribution: 'Corrected edition of the United Bible Societies 1969 Yoruba Bible.',
    sourceUrl: 'https://www.churchofjesuschrist.org/study/manual/translations-and-downloads/languages/yoruba?lang=eng',
    externalUrl: 'https://www.churchofjesuschrist.org/study/manual/translations-and-downloads/languages/yoruba?lang=eng',
    deliveryMode: 'external',
    isPopular: true,
    isActive: true,
    sortOrder: 65,
  },
  {
    code: 'YOR1980',
    shortName: 'YOR1980',
    fullName: 'Bibeli Yoruba Atọ́ka — Yoruba Reference Bible (1980)',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'KAYBAL Bible Mission',
    publicationYear: 1980,
    license: 'Copyright KAYBAL Bible Mission; online reading only',
    attribution: 'The Yoruba Reference Bible (Bibeli Yoruba Atọ́ka), published 1980.',
    sourceUrl: 'https://arc.dbs.org/data/scripture/YORYBA/',
    externalUrl: 'https://arc.dbs.org/data/scripture/YORYBA/',
    deliveryMode: 'external',
    isPopular: false,
    isActive: true,
    sortOrder: 68,
  },
  {
    code: 'YORBSN',
    shortName: 'BM2004',
    fullName: 'The Bible in Yoruba — Bibeli Mimọ (2004)',
    language: 'Yorùbá',
    languageCode: 'yor',
    publisher: 'Bible Society of Nigeria',
    publicationYear: 2004,
    license: 'RESERVED — no local redistribution without permission',
    attribution: 'The Yoruba Bible in the Ajayi Crowther line, published by the Bible Society of Nigeria.',
    sourceUrl: 'https://arc.dbs.org/data/scripture/YORBSN/index.html',
    externalUrl: 'https://arc.dbs.org/data/scripture/YORBSN/index.html',
    deliveryMode: 'external',
    isPopular: false,
    isActive: true,
    sortOrder: 70,
  },
];

function findEndOfCentralDirectory(zip: Buffer): number {
  const signature = 0x06054b50;
  const minimumOffset = Math.max(0, zip.length - 22 - 0xffff);
  for (let offset = zip.length - 22; offset >= minimumOffset; offset -= 1) {
    if (zip.readUInt32LE(offset) === signature) return offset;
  }
  throw new Error('Invalid ZIP: end-of-central-directory record not found.');
}

function readZipEntries(zip: Buffer): ZipEntry[] {
  const eocd = findEndOfCentralDirectory(zip);
  const entries = zip.readUInt16LE(eocd + 10);
  let cursor = zip.readUInt32LE(eocd + 16);
  const output: ZipEntry[] = [];

  for (let index = 0; index < entries; index += 1) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid ZIP: central-directory entry is malformed.');
    }
    const method = zip.readUInt16LE(cursor + 10);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const fileNameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const localHeaderOffset = zip.readUInt32LE(cursor + 42);
    const name = zip.toString('utf8', cursor + 46, cursor + 46 + fileNameLength);
    cursor += 46 + fileNameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue;
    if (zip.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP: local header missing for ${name}.`);
    }
    const localNameLength = zip.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = zip.readUInt16LE(localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const compressed = zip.subarray(dataOffset, dataOffset + compressedSize);
    let data: Buffer;

    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8) data = inflateRawSync(compressed);
    else throw new Error(`Unsupported ZIP compression method ${method} in ${name}.`);

    output.push({ name, data });
  }

  return output;
}

function cleanUsfm(raw: string): string {
  return raw
    .replace(/\\f\s[\s\S]*?\\f\*/g, ' ')
    .replace(/\\x\s[\s\S]*?\\x\*/g, ' ')
    .replace(/\\fe\s[\s\S]*?\\fe\*/g, ' ')
    .replace(/\\w\s+([^|\\]+)\|[^\\]*?\\w\*/g, '$1')
    .replace(/\\s[1-4]?\s+[^\n]*/g, ' ')
    .replace(/\\mt[1-4]?\s+[^\n]*/g, ' ')
    .replace(/\\h\s+[^\n]*/g, ' ')
    .replace(/\\toc[1-3]\s+[^\n]*/g, ' ')
    .replace(/\\[+a-zA-Z0-9_-]+\*/g, ' ')
    .replace(/\\[+a-zA-Z0-9_-]+\s?/g, ' ')
    .replace(/[{}~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseUsfmBook(content: string, bookNumber: number): VerseRow[] {
  const rows: VerseRow[] = [];
  const chapterMarkers = [...content.matchAll(/\\c\s+(\d+)\b/g)];

  for (let index = 0; index < chapterMarkers.length; index += 1) {
    const marker = chapterMarkers[index];
    const chapter = Number(marker[1]);
    const bodyStart = (marker.index ?? 0) + marker[0].length;
    const bodyEnd = index + 1 < chapterMarkers.length
      ? (chapterMarkers[index + 1].index ?? content.length)
      : content.length;
    const body = content.slice(bodyStart, bodyEnd);
    const verseMarkers = [...body.matchAll(/\\v\s+(\d+)(?:-\d+)?\s+([\s\S]*?)(?=\\v\s+\d+(?:-\d+)?\s+|$)/g)];

    for (const verseMarker of verseMarkers) {
      const verse = Number(verseMarker[1]);
      const text = cleanUsfm(verseMarker[2]);
      if (verse > 0 && text.length > 0) {
        rows.push({
          translation: 'OYCB',
          bookId: 0,
          bookNumber,
          chapter,
          verse,
          text,
        });
      }
    }
  }

  return rows;
}

function parseYorubaUsfmZip(zip: Buffer): VerseRow[] {
  const entries = readZipEntries(zip);
  const rows: VerseRow[] = [];
  const importedBooks = new Set<number>();

  for (const entry of entries) {
    if (!entry.name.toLowerCase().endsWith('.usfm')) continue;
    const content = entry.data.toString('utf8').replace(/^\uFEFF/, '');
    const idMatch = content.match(/^\\id\s+([A-Z0-9]{3})/m);
    const bookNumber = idMatch ? BIBLE_BOOK_CODES[idMatch[1].toUpperCase()] : undefined;
    if (!bookNumber) continue;
    const bookRows = parseUsfmBook(content, bookNumber);
    if (bookRows.length > 0) {
      importedBooks.add(bookNumber);
      rows.push(...bookRows);
    }
  }

  if (importedBooks.size !== 66) {
    throw new Error(`Expected 66 Yoruba Bible books, found ${importedBooks.size}; refusing partial import.`);
  }
  if (rows.length < 30000) {
    throw new Error(`Expected a complete Yoruba Bible corpus, found only ${rows.length} verses; refusing partial import.`);
  }
  return rows;
}

async function seedYorubaBibles(): Promise<void> {
  const connectionString = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('NEON_DATABASE_URL or DATABASE_URL must be configured.');

  const zipResponse = await fetch('https://ebible.org/Scriptures/yor_usfm.zip', {
    headers: { 'User-Agent': 'DailyLoveForJesus/1.0 (licensed Bible import)' },
  });
  if (!zipResponse.ok) {
    throw new Error(`Could not download the licensed Biblica Yoruba USFM archive: HTTP ${zipResponse.status}`);
  }

  const zip = Buffer.from(await zipResponse.arrayBuffer());
  const verses = parseYorubaUsfmZip(zip);
  const client = postgres(connectionString, {
    ssl: connectionString.includes('neon.tech') || connectionString.includes('supabase.co') ? 'require' : undefined,
    max: 1,
  });
  const db = drizzle(client, { schema });

  try {
    const books = await db.select({
      id: schema.bibleBooks.id,
      bookNumber: schema.bibleBooks.bookNumber,
    }).from(schema.bibleBooks);
    const bookIds = new Map(books.map((book) => [book.bookNumber, book.id]));

    if (bookIds.size !== 66) {
      throw new Error(`Expected 66 canonical Bible books in the target database, found ${bookIds.size}.`);
    }

    for (const verse of verses) {
      const bookId = bookIds.get(verse.bookNumber);
      if (!bookId) throw new Error(`Missing canonical book number ${verse.bookNumber}.`);
      verse.bookId = bookId;
    }

    // Keep the full Yoruba catalogue idempotent, then mark only the imported
    // OYCB edition as locally available. Other copyrighted versions stay external.
    await db.insert(schema.bibleTranslations).values(YORUBA_CATALOG).onConflictDoNothing();
    // Also downgrade an existing OYCB row before import: onConflictDoNothing
    // alone would preserve a stale local flag if a previous import was partial.
    await db.update(schema.bibleTranslations)
      .set({ deliveryMode: 'external', updatedAt: new Date() })
      .where(eq(schema.bibleTranslations.code, 'OYCB'));
    // Keep OYCB external until the complete corpus is verified below.
    const batchSize = 250;
    for (let start = 0; start < verses.length; start += batchSize) {
      const batch = verses.slice(start, start + batchSize);
      await db.insert(schema.bibleVerses).values(batch).onConflictDoUpdate({
        target: [
          schema.bibleVerses.translation,
          schema.bibleVerses.bookNumber,
          schema.bibleVerses.chapter,
          schema.bibleVerses.verse,
        ],
        set: { text: sql`excluded.text` },
      });
    }

    const verificationRows = await client.unsafe(
      'SELECT count(*)::int AS verse_count, count(DISTINCT book_number)::int AS book_count FROM public.bible_verses WHERE translation = $1',
      ['OYCB'],
    );
    const verification = verificationRows[0] as unknown as { verse_count: number; book_count: number } | undefined;
    const importedVerseCount = Number(verification?.verse_count ?? 0);
    const importedBookCount = Number(verification?.book_count ?? 0);

    if (importedVerseCount < 30000 || importedBookCount !== 66) {
      throw new Error(
        `OYCB verification failed: ${importedVerseCount} verses across ${importedBookCount} books.`,
      );
    }

    await db.update(schema.bibleTranslations)
      .set({
        deliveryMode: 'local',
        isActive: true,
        updatedAt: new Date(),
      })
      .where(eq(schema.bibleTranslations.code, 'OYCB'));

    const checksum = (await import('node:crypto')).createHash('sha256')
      .update(verses.map((verse) => `${verse.bookNumber}:${verse.chapter}:${verse.verse}:${verse.text}`).join('\\n'))
      .digest('hex');
    console.log(
      `Verified and imported ${importedVerseCount.toLocaleString()} Biblica OYCB verses across ${importedBookCount} books (SHA-256 ${checksum}).`,
    );
  } finally {
    await client.end();
  }
}

seedYorubaBibles().catch((error: unknown) => {
  console.error('Yoruba Bible import failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
