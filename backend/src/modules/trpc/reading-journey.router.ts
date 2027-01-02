import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import * as schema from '@db/schema';
import type { DatabaseService } from '../../database/database.service';

export type ChapterItem = { bookNumber: number; bookName: string; chapter: number; verseCount: number };

export function makeDailySchedule(chapters: ChapterItem[], days: number): ChapterItem[][] {
  const schedule: ChapterItem[][] = [];
  let cursor = 0;
  let remainingVerses = chapters.reduce((sum, chapter) => sum + chapter.verseCount, 0);
  for (let day = 0; day < days; day++) {
    const daysLeft = days - day;
    const chaptersLeft = chapters.length - cursor;
    if (chaptersLeft <= 0) {
      schedule.push([]);
      continue;
    }
    const target = remainingVerses / daysLeft;
    const selected: ChapterItem[] = [];
    let total = 0;
    while (cursor < chapters.length) {
      const chapter = chapters[cursor];
      if (selected.length > 0 && chapters.length - cursor <= daysLeft - 1) break;
      if (selected.length > 0 && Math.abs(total - target) <= Math.abs(total + chapter.verseCount - target)) break;
      selected.push(chapter);
      total += chapter.verseCount;
      cursor++;
      if (total >= target && selected.length > 0) break;
    }
    if (!selected.length && cursor < chapters.length) {
      selected.push(chapters[cursor++]);
      total = selected[0].verseCount;
    }
    remainingVerses -= total;
    schedule.push(selected);
  }
  return schedule;
}

function utcDatePlus(date: Date, days: number) {
  const value = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  value.setUTCDate(value.getUTCDate() + days);
  return value;
}

export function isRetryForSameReadingPlan(existingPlanId: string, requestedPlanId: string): boolean {
  return existingPlanId === requestedPlanId;
}

export function streakMetrics(dates: string[]) {
  const set = new Set(dates);
  const sorted = [...set].sort();
  let longest = 0;
  let run = 0;
  let previous: Date | null = null;
  for (const value of sorted) {
    const current = new Date(`${value}T00:00:00.000Z`);
    run = previous && (current.getTime() - previous.getTime() === 86400000) ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = current;
  }
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const todayKey = today.toISOString().slice(0, 10);
  const yesterday = utcDatePlus(today, -1).toISOString().slice(0, 10);
  let currentStreak = 0;
  let cursor = set.has(todayKey) ? today : set.has(yesterday) ? utcDatePlus(today, -1) : null;
  while (cursor && set.has(cursor.toISOString().slice(0, 10))) {
    currentStreak++;
    cursor = utcDatePlus(cursor, -1);
  }
  return { currentStreak, longestStreak: longest };
}

export function buildReadingJourneyRouter(createRouter: any, protectedProcedure: any, databaseService: DatabaseService) {
  return createRouter({
    catalog: protectedProcedure.query(async () => {
      const db = databaseService.getDb();
      return db.select({
        id: schema.personalReadingPlanCatalog.id,
        slug: schema.personalReadingPlanCatalog.slug,
        name: schema.personalReadingPlanCatalog.name,
        scope: schema.personalReadingPlanCatalog.scope,
        durationDays: schema.personalReadingPlanCatalog.durationDays,
        description: schema.personalReadingPlanCatalog.description,
      }).from(schema.personalReadingPlanCatalog)
        .where(eq(schema.personalReadingPlanCatalog.isActive, true))
        .orderBy(asc(schema.personalReadingPlanCatalog.durationDays));
    }),

    active: protectedProcedure.query(async ({ ctx }: any) => {
      const db = databaseService.getDb();
      const rows = await db.select({
        id: schema.userReadingPlanEnrollments.id,
        planId: schema.userReadingPlanEnrollments.planId,
        planName: schema.personalReadingPlanCatalog.name,
        slug: schema.personalReadingPlanCatalog.slug,
        scope: schema.personalReadingPlanCatalog.scope,
        durationDays: schema.personalReadingPlanCatalog.durationDays,
        startDate: schema.userReadingPlanEnrollments.startDate,
        pausedAt: schema.userReadingPlanEnrollments.pausedAt,
        status: schema.userReadingPlanEnrollments.status,
        startedAt: schema.userReadingPlanEnrollments.startedAt,
      }).from(schema.userReadingPlanEnrollments)
        .innerJoin(schema.personalReadingPlanCatalog, eq(schema.userReadingPlanEnrollments.planId, schema.personalReadingPlanCatalog.id))
        .where(and(eq(schema.userReadingPlanEnrollments.userId, ctx.user.id), inArray(schema.userReadingPlanEnrollments.status, ['active', 'paused'])))
        .orderBy(desc(schema.userReadingPlanEnrollments.startedAt)).limit(1);
      if (!rows[0]) return null;
      const enrollment = rows[0];
      const start = new Date(enrollment.startDate);
      const today = enrollment.status === 'paused' && enrollment.pausedAt ? new Date(enrollment.pausedAt) : new Date();
      const dayNumber = Math.max(1, Math.floor((Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())) / 86400000) + 1);
      const days = await db.select({
        dayNumber: schema.userReadingPlanDays.dayNumber,
        scheduledDate: schema.userReadingPlanDays.scheduledDate,
        readings: schema.userReadingPlanDays.readings,
        status: schema.userReadingPlanDays.status,
      }).from(schema.userReadingPlanDays)
        .where(and(eq(schema.userReadingPlanDays.enrollmentId, enrollment.id), sql`${schema.userReadingPlanDays.dayNumber} between ${dayNumber} and ${dayNumber + 6}`))
        .orderBy(asc(schema.userReadingPlanDays.dayNumber));
      const completedDays = await db.select({ count: sql<number>`count(*)::int` })
        .from(schema.userReadingPlanDays)
        .where(and(eq(schema.userReadingPlanDays.enrollmentId, enrollment.id), eq(schema.userReadingPlanDays.status, 'completed')));
      return { ...enrollment, dayNumber, completedDays: completedDays[0]?.count ?? 0, days };
    }),

    start: protectedProcedure
      .input(z.object({ planId: z.string().uuid(), clientMutationId: z.string().uuid().optional(), startDate: z.date().optional() }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        const clientMutationId = input.clientMutationId as string | undefined;
        if (clientMutationId) {
          const existing = await db.select({
            id: schema.userReadingPlanEnrollments.id,
            planId: schema.userReadingPlanEnrollments.planId,
            startDate: schema.userReadingPlanEnrollments.startDate,
          }).from(schema.userReadingPlanEnrollments).where(and(
            eq(schema.userReadingPlanEnrollments.id, clientMutationId),
            eq(schema.userReadingPlanEnrollments.userId, ctx.user.id),
          )).limit(1);
          if (existing.length) {
            if (!isRetryForSameReadingPlan(existing[0].planId, input.planId)) {
              throw new TRPCError({ code: 'CONFLICT', message: 'This retry ID is already linked to a different reading plan.' });
            }
            const [existingPlan] = await db.select({
              name: schema.personalReadingPlanCatalog.name,
              durationDays: schema.personalReadingPlanCatalog.durationDays,
            }).from(schema.personalReadingPlanCatalog)
              .where(eq(schema.personalReadingPlanCatalog.id, existing[0].planId)).limit(1);
            if (!existingPlan) throw new TRPCError({ code: 'NOT_FOUND', message: 'The original reading plan is no longer available.' });
            return {
              enrollmentId: existing[0].id,
              planName: existingPlan.name,
              startDate: existing[0].startDate,
              durationDays: existingPlan.durationDays,
              alreadyStarted: true,
            };
          }
        }
        const [plan] = await db.select().from(schema.personalReadingPlanCatalog)
          .where(and(eq(schema.personalReadingPlanCatalog.id, input.planId), eq(schema.personalReadingPlanCatalog.isActive, true))).limit(1);
        if (!plan) throw new TRPCError({ code: 'NOT_FOUND', message: 'Reading plan not found.' });

        const books = await db.select({
          bookNumber: schema.bibleBooks.bookNumber,
          name: schema.bibleBooks.name,
          testament: schema.bibleBooks.testament,
        }).from(schema.bibleBooks)
          .where(plan.scope === 'old_testament' ? eq(schema.bibleBooks.testament, 'old') :
            plan.scope === 'new_testament' ? eq(schema.bibleBooks.testament, 'new') : sql`true`)
          .orderBy(asc(schema.bibleBooks.order));
        if (!books.length) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Bible book catalogue is not available.' });
        const counts = await db.select({
          bookNumber: schema.bibleVerses.bookNumber,
          chapter: schema.bibleVerses.chapter,
          verseCount: sql<number>`count(*)::int`,
        }).from(schema.bibleVerses)
          .where(eq(schema.bibleVerses.translation, 'KJV'))
          .groupBy(schema.bibleVerses.bookNumber, schema.bibleVerses.chapter)
          .orderBy(asc(schema.bibleVerses.bookNumber), asc(schema.bibleVerses.chapter));
        const bookNames = new Map(books.map((book: any) => [book.bookNumber, book.name]));
        const chapters: ChapterItem[] = counts
          .filter((row: any) => bookNames.has(row.bookNumber))
          .map((row: any) => ({
            bookNumber: row.bookNumber,
            bookName: bookNames.get(row.bookNumber) as string,
            chapter: row.chapter,
            verseCount: Number(row.verseCount) || 30,
          }));
        if (!chapters.length) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Bible verse counts are not available to build a balanced schedule.' });
        }
        const schedule = makeDailySchedule(chapters, plan.durationDays);
        const startDate = input.startDate ?? new Date();
        const normalizedStart = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
        return db.transaction(async (tx: any) => {
          if (clientMutationId) {
            // Serializes retries for the same user so a duplicate cannot mark the first enrollment as changed.
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.user.id})::bigint)`);
            const [existing] = await tx.select({
              id: schema.userReadingPlanEnrollments.id,
              planId: schema.userReadingPlanEnrollments.planId,
              startDate: schema.userReadingPlanEnrollments.startDate,
            }).from(schema.userReadingPlanEnrollments).where(and(
              eq(schema.userReadingPlanEnrollments.id, clientMutationId),
              eq(schema.userReadingPlanEnrollments.userId, ctx.user.id),
            )).limit(1);
            if (existing) {
              if (!isRetryForSameReadingPlan(existing.planId, input.planId)) {
                throw new TRPCError({ code: 'CONFLICT', message: 'This retry ID is already linked to a different reading plan.' });
              }
              return {
                enrollmentId: existing.id,
                planName: plan.name,
                startDate: existing.startDate,
                durationDays: plan.durationDays,
                alreadyStarted: true,
              };
            }
          }
          await tx.update(schema.userReadingPlanEnrollments)
            .set({ status: 'changed', endedAt: new Date() })
            .where(and(eq(schema.userReadingPlanEnrollments.userId, ctx.user.id), inArray(schema.userReadingPlanEnrollments.status, ['active', 'paused'])));
          const [enrollment] = await tx.insert(schema.userReadingPlanEnrollments).values({
            ...(clientMutationId ? { id: clientMutationId } : {}),
            userId: ctx.user.id,
            planId: plan.id,
            startDate: normalizedStart,
            status: 'active',
            scheduleVersion: 1,
          }).returning({ id: schema.userReadingPlanEnrollments.id });
          const dayRows = schedule.map((readings, index) => ({
            enrollmentId: enrollment.id,
            dayNumber: index + 1,
            scheduledDate: utcDatePlus(normalizedStart, index),
            readings,
          }));
          await tx.insert(schema.userReadingPlanDays).values(dayRows);
          const priorCompletions = await tx.select({
            bookNumber: schema.userReadingCompletions.bookNumber,
            chapter: schema.userReadingCompletions.chapter,
          }).from(schema.userReadingCompletions).where(eq(schema.userReadingCompletions.userId, ctx.user.id));
          const priorSet = new Set(priorCompletions.map((item: any) => `${item.bookNumber}:${item.chapter}`));
          for (const day of dayRows) {
            if (day.readings.length && day.readings.every((item) => priorSet.has(`${item.bookNumber}:${item.chapter}`))) {
              await tx.update(schema.userReadingPlanDays)
                .set({ status: 'completed', completedAt: new Date() })
                .where(and(
                  eq(schema.userReadingPlanDays.enrollmentId, enrollment.id),
                  eq(schema.userReadingPlanDays.dayNumber, day.dayNumber),
                ));
            }
          }
          return { enrollmentId: enrollment.id, planName: plan.name, startDate: normalizedStart, durationDays: plan.durationDays, alreadyStarted: false };
        });
      }),

    pause: protectedProcedure.mutation(async ({ ctx }: any) => {
      const db = databaseService.getDb();
      const [row] = await db.update(schema.userReadingPlanEnrollments)
        .set({ status: 'paused', pausedAt: new Date() })
        .where(and(eq(schema.userReadingPlanEnrollments.userId, ctx.user.id), eq(schema.userReadingPlanEnrollments.status, 'active')))
        .returning({ id: schema.userReadingPlanEnrollments.id });
      return { success: Boolean(row) };
    }),

    resume: protectedProcedure.mutation(async ({ ctx }: any) => {
      const db = databaseService.getDb();
      const [paused] = await db.select({
        id: schema.userReadingPlanEnrollments.id,
        startDate: schema.userReadingPlanEnrollments.startDate,
        pausedAt: schema.userReadingPlanEnrollments.pausedAt,
      }).from(schema.userReadingPlanEnrollments)
        .where(and(eq(schema.userReadingPlanEnrollments.userId, ctx.user.id), eq(schema.userReadingPlanEnrollments.status, 'paused')))
        .orderBy(desc(schema.userReadingPlanEnrollments.startedAt)).limit(1);
      if (!paused) return { success: false };
      const now = new Date();
      const pauseStarted = paused.pausedAt ?? now;
      const nowUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const pausedUtc = Date.UTC(pauseStarted.getUTCFullYear(), pauseStarted.getUTCMonth(), pauseStarted.getUTCDate());
      const shiftDays = Math.max(0, Math.round((nowUtc - pausedUtc) / 86400000));
      await db.update(schema.userReadingPlanEnrollments).set({
        status: 'active',
        pausedAt: null,
        startDate: utcDatePlus(paused.startDate, shiftDays),
      }).where(eq(schema.userReadingPlanEnrollments.id, paused.id));
      if (shiftDays > 0) {
        const scheduled = await db.select({
          id: schema.userReadingPlanDays.id,
          scheduledDate: schema.userReadingPlanDays.scheduledDate,
          status: schema.userReadingPlanDays.status,
        }).from(schema.userReadingPlanDays).where(eq(schema.userReadingPlanDays.enrollmentId, paused.id));
        for (const day of scheduled) {
          if (day.status !== 'completed') {
            await db.update(schema.userReadingPlanDays)
              .set({ scheduledDate: utcDatePlus(day.scheduledDate, shiftDays) })
              .where(eq(schema.userReadingPlanDays.id, day.id));
          }
        }
      }
      return { success: true };
    }),

    completeChapter: protectedProcedure
      .input(z.object({ bookNumber: z.number().int().min(1).max(66), chapter: z.number().int().positive() }))
      .mutation(async ({ ctx, input }: any) => {
        const db = databaseService.getDb();
        const [book] = await db.select({ id: schema.bibleBooks.id, chapters: schema.bibleBooks.chapters })
          .from(schema.bibleBooks).where(eq(schema.bibleBooks.bookNumber, input.bookNumber)).limit(1);
        if (!book || input.chapter > book.chapters) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid Bible chapter.' });
        const [verseCount] = await db.select({ count: sql<number>`count(*)::int` })
          .from(schema.bibleVerses).where(and(eq(schema.bibleVerses.translation, 'KJV'), eq(schema.bibleVerses.bookNumber, input.bookNumber), eq(schema.bibleVerses.chapter, input.chapter)));
        const completedAt = new Date();
        const [inserted] = await db.insert(schema.userReadingCompletions).values({
          userId: ctx.user.id,
          bookNumber: input.bookNumber,
          chapter: input.chapter,
          verseCount: verseCount?.count ?? 0,
          completedAt,
          source: 'reading_journey',
        }).onConflictDoNothing().returning({ id: schema.userReadingCompletions.id });
        const existingProgress = await db.select({ id: schema.userReadingProgress.id })
          .from(schema.userReadingProgress)
          .where(and(
            eq(schema.userReadingProgress.userId, ctx.user.id),
            eq(schema.userReadingProgress.bookId, book.id),
            eq(schema.userReadingProgress.chapter, input.chapter),
          )).limit(1);
        if (existingProgress[0]) {
          await db.update(schema.userReadingProgress).set({
            completed: true,
            lastVerse: verseCount?.count ?? 0,
            updatedAt: completedAt,
          }).where(eq(schema.userReadingProgress.id, existingProgress[0].id));
        } else {
          await db.insert(schema.userReadingProgress).values({
            userId: ctx.user.id,
            bookId: book.id,
            chapter: input.chapter,
            completed: true,
            lastVerse: verseCount?.count ?? 0,
            updatedAt: completedAt,
          });
        }
        if (inserted) {
          await db.insert(schema.readingLogs).values({
            userId: ctx.user.id,
            contentId: `bible:${input.bookNumber}:${input.chapter}`,
            contentType: 'bible_chapter',
            bookNumber: input.bookNumber,
            chapter: input.chapter,
            timeSpent: 0,
            scrollDepth: 100,
            completedAt,
            clientLogId: `journey:${ctx.user.id}:${input.bookNumber}:${input.chapter}`,
          }).onConflictDoNothing();
        }
        const enrollments = await db.select({ id: schema.userReadingPlanEnrollments.id })
          .from(schema.userReadingPlanEnrollments)
          .where(and(eq(schema.userReadingPlanEnrollments.userId, ctx.user.id), inArray(schema.userReadingPlanEnrollments.status, ['active', 'paused'])));
        if (enrollments[0]) {
            const allDone = new Set((await db.select({
            bookNumber: schema.userReadingCompletions.bookNumber,
            chapter: schema.userReadingCompletions.chapter,
          }).from(schema.userReadingCompletions).where(eq(schema.userReadingCompletions.userId, ctx.user.id)))
            .map((item: any) => `${item.bookNumber}:${item.chapter}`));
          const days = await db.select({ id: schema.userReadingPlanDays.id, readings: schema.userReadingPlanDays.readings })
            .from(schema.userReadingPlanDays)
            .where(eq(schema.userReadingPlanDays.enrollmentId, enrollments[0].id));
          for (const day of days) {
            const readings = (day.readings ?? []) as ChapterItem[];
            if (readings.length && readings.every((item) => allDone.has(`${item.bookNumber}:${item.chapter}`))) {
              await db.update(schema.userReadingPlanDays).set({ status: 'completed', completedAt })
                .where(eq(schema.userReadingPlanDays.id, day.id));
            }
          }
          const [totals] = await db.select({ total: sql<number>`count(*)::int` }).from(schema.userReadingPlanDays)
            .where(eq(schema.userReadingPlanDays.enrollmentId, enrollments[0].id));
          const [completedTotals] = await db.select({ total: sql<number>`count(*)::int` }).from(schema.userReadingPlanDays)
            .where(and(eq(schema.userReadingPlanDays.enrollmentId, enrollments[0].id), eq(schema.userReadingPlanDays.status, 'completed')));
          if (totals?.total && completedTotals?.total >= totals.total) {
            await db.update(schema.userReadingPlanEnrollments)
              .set({ status: 'completed', endedAt: completedAt })
              .where(eq(schema.userReadingPlanEnrollments.id, enrollments[0].id));
          }
        }
        return { success: true, alreadyCompleted: !inserted };
      }),

    analytics: protectedProcedure.query(async ({ ctx }: any) => {
      const db = databaseService.getDb();
      const completions = await db.select({
        bookNumber: schema.userReadingCompletions.bookNumber,
        chapter: schema.userReadingCompletions.chapter,
        verseCount: schema.userReadingCompletions.verseCount,
        completedAt: schema.userReadingCompletions.completedAt,
      }).from(schema.userReadingCompletions)
        .where(eq(schema.userReadingCompletions.userId, ctx.user.id))
        .orderBy(asc(schema.userReadingCompletions.completedAt));
      const books = await db.select({
        bookNumber: schema.bibleBooks.bookNumber,
        name: schema.bibleBooks.name,
        chapters: schema.bibleBooks.chapters,
        testament: schema.bibleBooks.testament,
      }).from(schema.bibleBooks).orderBy(asc(schema.bibleBooks.order));
      const counts = new Map<number, number>();
      for (const item of completions) counts.set(item.bookNumber, (counts.get(item.bookNumber) ?? 0) + 1);
      const booksRead = books.filter((book: any) => (counts.get(book.bookNumber) ?? 0) > 0);
      const booksCompleted = books.filter((book: any) => (counts.get(book.bookNumber) ?? 0) >= book.chapters);
      const neverRead = books.filter((book: any) => !counts.has(book.bookNumber));
      const byDay = new Map<string, number>();
      for (const item of completions) {
        const day = new Date(item.completedAt).toISOString().slice(0, 10);
        byDay.set(day, (byDay.get(day) ?? 0) + 1);
      }
      const streak = streakMetrics([...byDay.keys()]);
      const todayKey = new Date().toISOString().slice(0, 10);
      const weekStart = utcDatePlus(new Date(), -6).toISOString().slice(0, 10);
      const monthStart = utcDatePlus(new Date(), -29).toISOString().slice(0, 10);
      const weeklyChapters = [...byDay.entries()].filter(([day]) => day >= weekStart && day <= todayKey).reduce((sum, [, count]) => sum + count, 0);
      const monthlyChapters = [...byDay.entries()].filter(([day]) => day >= monthStart && day <= todayKey).reduce((sum, [, count]) => sum + count, 0);
      const recentDays = Array.from({ length: 30 }, (_, index) => {
        const date = utcDatePlus(new Date(), index - 29).toISOString().slice(0, 10);
        return { date, chapters: byDay.get(date) ?? 0 };
      });
      const saved = await db.select({ count: sql<number>`count(*)::int` })
        .from(schema.userFavorites)
        .where(and(eq(schema.userFavorites.userId, ctx.user.id), eq(schema.userFavorites.type, 'verse')));
      const active = await db.select({ id: schema.userReadingPlanEnrollments.id, planId: schema.userReadingPlanEnrollments.planId })
        .from(schema.userReadingPlanEnrollments)
        .where(and(eq(schema.userReadingPlanEnrollments.userId, ctx.user.id), eq(schema.userReadingPlanEnrollments.status, 'active')))
        .limit(1);
      let planProgress = null;
      if (active[0]) {
        const [total] = await db.select({ count: sql<number>`count(*)::int` }).from(schema.userReadingPlanDays)
          .where(eq(schema.userReadingPlanDays.enrollmentId, active[0].id));
        const [done] = await db.select({ count: sql<number>`count(*)::int` }).from(schema.userReadingPlanDays)
          .where(and(eq(schema.userReadingPlanDays.enrollmentId, active[0].id), eq(schema.userReadingPlanDays.status, 'completed')));
        planProgress = { completedDays: done?.count ?? 0, totalDays: total?.count ?? 0, percent: total?.count ? Math.round((done.count / total.count) * 100) : 0 };
      }
      return {
        booksRead: booksRead.length,
        booksCompleted: booksCompleted.length,
        chaptersRead: completions.length,
        versesRead: completions.reduce((sum: number, item: any) => sum + (item.verseCount ?? 0), 0),
        savedPassages: saved[0]?.count ?? 0,
        neverRead: neverRead.map((book: any) => ({ bookNumber: book.bookNumber, name: book.name })),
        mostReadBooks: booksRead.map((book: any) => ({ name: book.name, chapters: counts.get(book.bookNumber) ?? 0 }))
          .sort((a: any, b: any) => b.chapters - a.chapters).slice(0, 5),
        leastReadBooks: booksRead.map((book: any) => ({ name: book.name, chapters: counts.get(book.bookNumber) ?? 0 }))
          .sort((a: any, b: any) => a.chapters - b.chapters).slice(0, 5),
        dailyActivity: recentDays,
        weeklyChapters,
        monthlyChapters,
        currentStreak: streak.currentStreak,
        longestStreak: streak.longestStreak,
        planProgress,
      };
    }),
  });
}
