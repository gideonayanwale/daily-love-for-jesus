import { z } from "zod";
import { createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { bibleBooks, bibleVerses, bibleTranslations } from "@db/schema";
import { eq, and, sql, like } from "drizzle-orm";
import { bibleService, POPULAR_TRANSLATIONS } from "./lib/bibleService";

export const bibleRouter = createRouter({
  translations: publicQuery.query(async () => {
    try {
      const list = await bibleService.getTranslations();
      const db = await getDb();
      const catalog = await db
        .select()
        .from(bibleTranslations)
        .where(eq(bibleTranslations.isActive, true))
        .orderBy(bibleTranslations.sortOrder);
      const merged = new Map<string, (typeof list)[number]>();
      const add = (item: (typeof list)[number]) => {
        const aliases = [item.code, item.shortName]
          .filter((value): value is string => Boolean(value))
          .map((value) => value.toUpperCase());
        if (aliases.includes("NIV")) return;
        for (const alias of aliases) merged.set(alias, item);
      };
      for (const item of list) add(item);
      for (const row of catalog) {
        add({
          code: row.code,
          shortName: row.shortName,
          fullName: row.fullName,
          language: row.language,
          isPopular: row.isPopular,
          deliveryMode: row.deliveryMode as "local" | "external" | "provider",
          externalUrl: row.externalUrl,
          license: row.license,
          publisher: row.publisher,
          publicationYear: row.publicationYear,
          attribution: row.attribution,
        });
      }
      return [...new Set(merged.values())];
    } catch {
      return POPULAR_TRANSLATIONS;
    }
  }),

  popularTranslations: publicQuery.query(async () => {
    try {
      const db = await getDb();
      const catalog = await db
        .select()
        .from(bibleTranslations)
        .where(and(eq(bibleTranslations.isActive, true), eq(bibleTranslations.isPopular, true)))
        .orderBy(bibleTranslations.sortOrder);
      const merged = new Map<string, (typeof POPULAR_TRANSLATIONS)[number]>();
      const add = (item: (typeof POPULAR_TRANSLATIONS)[number]) => {
        const aliases = [item.code, item.shortName]
          .filter((value): value is string => Boolean(value))
          .map((value) => value.toUpperCase());
        if (aliases.includes("NIV")) return;
        for (const alias of aliases) merged.set(alias, item);
      };
      for (const item of POPULAR_TRANSLATIONS) add(item);
      // Catalog rows are processed last; Map.set intentionally replaces static
      // fallbacks so database delivery metadata (including OYCB external mode) wins.
      for (const row of catalog) {
        add({
          code: row.code,
          shortName: row.shortName,
          fullName: row.fullName,
          language: row.language,
          isPopular: row.isPopular,
          deliveryMode: row.deliveryMode as "local" | "external" | "provider",
          externalUrl: row.externalUrl,
          license: row.license,
          publisher: row.publisher,
          publicationYear: row.publicationYear,
          attribution: row.attribution,
        });
      }
      return [...new Set(merged.values())];
    } catch {
      return POPULAR_TRANSLATIONS;
    }
  }),

  books: publicQuery.query(async () => {
    const db = await getDb();
    return db.select().from(bibleBooks).orderBy(bibleBooks.order);
  }),

  bookById: publicQuery
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await getDb();
      return db.query.bibleBooks.findFirst({
        where: eq(bibleBooks.id, input.id),
      });
    }),

  chapters: publicQuery
    .input(z.object({ bookNumber: z.number().int().min(1).max(66) }))
    .query(async ({ input }) => {
      const db = await getDb();
      try {
        const book = await db.query.bibleBooks.findFirst({
          where: eq(bibleBooks.bookNumber, input.bookNumber),
        });

        if (!book) return [];

        // If chapters count is known on book metadata, generate 1..chapters
        if (book.chapters && book.chapters > 0) {
          return Array.from({ length: book.chapters }, (_, i) => i + 1);
        }

        // Otherwise get all unique chapters for this book from verses
        const result = await db
          .select({ chapter: bibleVerses.chapter })
          .from(bibleVerses)
          .where(eq(bibleVerses.bookNumber, input.bookNumber))
          .groupBy(bibleVerses.chapter)
          .orderBy(bibleVerses.chapter);

        return result.map((r) => r.chapter);
      } catch {
        // Fallback: return chapters based on book
        const book = await db.query.bibleBooks.findFirst({
          where: eq(bibleBooks.bookNumber, input.bookNumber),
        });
        if (book?.chapters) {
          return Array.from({ length: book.chapters }, (_, i) => i + 1);
        }
        return [];
      }
    }),

  verses: publicQuery
    .input(
      z.object({
        bookNumber: z.number().int().min(1).max(66),
        chapter: z.number().int().min(1).max(150),
        translation: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9_-]+$/).optional().default("KJV"),
      })
    )
    .query(async ({ input }) => {
      const translation = (input.translation || "KJV").toUpperCase();

      // Prefer the seeded local database for every imported translation.
      try {
        const db = await getDb();
        const rows = await db
          .select()
          .from(bibleVerses)
          .where(and(
            eq(bibleVerses.translation, translation),
            eq(bibleVerses.bookNumber, input.bookNumber),
            eq(bibleVerses.chapter, input.chapter),
          ))
          .orderBy(bibleVerses.verse);
        if (rows.length > 0) return rows;
      } catch {
        // Keep the existing remote translation fallback when local storage is unavailable.
      }

      const catalogEntry = await (async () => {
        try {
          const db = await getDb();
          return await db.select().from(bibleTranslations)
            .where(eq(bibleTranslations.code, translation)).then((rows) => rows[0] ?? null);
        } catch {
          return null;
        }
      })();
      if (catalogEntry?.deliveryMode === "local") {
        throw new Error(`Translation ${translation} is registered for local reading but has not been seeded yet.`);
      }
      return bibleService.getChapter(translation, input.bookNumber, input.chapter);
    }),

  verse: publicQuery
    .input(
      z.object({
        bookNumber: z.number(),
        chapter: z.number(),
        verse: z.number().int().min(1).max(176),
        translation: z.string().optional().default("KJV"),
      })
    )
    .query(async ({ input }) => {
      const translation = (input.translation || "KJV").toUpperCase();

      try {
        const db = await getDb();
        const row = await db
          .select()
          .from(bibleVerses)
          .where(and(
            eq(bibleVerses.translation, translation),
            eq(bibleVerses.bookNumber, input.bookNumber),
            eq(bibleVerses.chapter, input.chapter),
            eq(bibleVerses.verse, input.verse),
          ))
          .then((rows) => rows[0] ?? null);
        if (row) return row;
      } catch {
        // Fall back to the configured online provider.
      }

      const chapterVerses = await bibleService.getChapter(
        translation,
        input.bookNumber,
        input.chapter
      );
      return chapterVerses.find((v) => v.verse === input.verse) ?? null;
    }),

  compareVerse: publicQuery
    .input(
      z.object({
        bookNumber: z.number(),
        chapter: z.number(),
        verse: z.number(),
        translations: z.array(z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9_-]+$/)).max(10).optional(),
      })
    )
    .query(async ({ input }) => {
      const requestedVersions = input.translations?.length
        ? input.translations
        : ["KJV", "WEB", "ESV"];
      const selectedVersions = [...new Set(
        requestedVersions.map((value) => value.toUpperCase()).filter((value) => value !== "NIV"),
      )];
      const versions = selectedVersions.length > 0 ? selectedVersions : ["KJV", "WEB", "ESV"];

      let db: Awaited<ReturnType<typeof getDb>> | null = null;
      try {
        db = await getDb();
      } catch {
        // Continue with provider fallback when the content database is unavailable.
      }

      const results = await Promise.allSettled(
        versions.map(async (translation) => {
          if (db) {
            try {
              const rows = await db
                .select({ text: bibleVerses.text })
                .from(bibleVerses)
                .where(and(
                  eq(bibleVerses.translation, translation),
                  eq(bibleVerses.bookNumber, input.bookNumber),
                  eq(bibleVerses.chapter, input.chapter),
                  eq(bibleVerses.verse, input.verse),
                ))
                .limit(1);
              if (rows[0]) {
                return {
                  translation,
                  text: rows[0].text,
                  fullName: POPULAR_TRANSLATIONS.find(
                    (item) => (item.code ?? item.shortName).toUpperCase() === translation,
                  )?.fullName,
                };
              }
            } catch {
              // Use the configured provider for translations not available locally.
            }
          }

          const remote = await bibleService.compareVerse(
            input.bookNumber,
            input.chapter,
            input.verse,
            [translation],
          );
          return remote[0] ?? {
            translation,
            text: "Verse not found in this translation",
          };
        }),
      );
      return results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    }),

  search: publicQuery
    .input(
      z.object({
        query: z.string().trim().min(1).max(200),
        translation: z.string().optional().default("KJV"),
      })
    )
    .query(async ({ input }) => {
      const translation = (input.translation || "KJV").toUpperCase();

      try {
        const db = await getDb();
        const dbResults = await db
          .select({
            id: bibleVerses.id,
            bookNumber: bibleVerses.bookNumber,
            chapter: bibleVerses.chapter,
            verse: bibleVerses.verse,
            text: bibleVerses.text,
          })
          .from(bibleVerses)
          .where(and(
            eq(bibleVerses.translation, translation),
            like(bibleVerses.text, `%${input.query}%`),
          ))
          .limit(50);
        if (dbResults.length > 0) {
          return dbResults.map((row) => ({ ...row, translation }));
        }
      } catch {
        // Fall back to the configured online provider.
      }

      return bibleService.search(translation, input.query);
    }),

  randomVerse: publicQuery
    .input(
      z
        .object({
          translation: z.string().optional().default("KJV"),
        })
        .optional()
    )
    .query(async ({ input }) => {
      const db = await getDb();
      const translation = (input?.translation ?? "KJV").toUpperCase();
      try {
        const result = await db
          .select()
          .from(bibleVerses)
          .where(eq(bibleVerses.translation, translation))
          .orderBy(sql`RANDOM()`)
          .limit(1);

        if (result.length > 0) {
          const book = await db.query.bibleBooks.findFirst({
            where: eq(bibleBooks.bookNumber, result[0].bookNumber),
          });
          return {
            ...result[0],
            bookName: book?.name ?? "",
            translation,
          };
        }
      } catch {
        // Fall back
      }

      // Default inspirational fallback: John 3:16 in requested translation
      const trans = translation;
      const verses = await bibleService.getChapter(trans, 43, 3);
      const j16 = verses.find((v) => v.verse === 16);
      return {
        id: 43003016,
        bookNumber: 43,
        chapter: 3,
        verse: 16,
        text: j16?.text ?? "For God so loved the world, that he gave his only begotten Son...",
        bookName: "John",
        translation: trans,
      };
    }),
});
