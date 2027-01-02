import test from 'node:test';
import assert from 'node:assert/strict';
import { isRetryForSameReadingPlan, makeDailySchedule, streakMetrics, type ChapterItem } from './reading-journey.router';

test('daily reading schedule covers every chapter exactly once and balances verse load', () => {
  const chapters: ChapterItem[] = [
    { bookNumber: 1, bookName: 'Genesis', chapter: 1, verseCount: 31 },
    { bookNumber: 1, bookName: 'Genesis', chapter: 2, verseCount: 25 },
    { bookNumber: 1, bookName: 'Genesis', chapter: 3, verseCount: 48 },
    { bookNumber: 1, bookName: 'Genesis', chapter: 4, verseCount: 24 },
    { bookNumber: 1, bookName: 'Genesis', chapter: 5, verseCount: 26 },
    { bookNumber: 1, bookName: 'Genesis', chapter: 6, verseCount: 50 },
  ];
  const schedule = makeDailySchedule(chapters, 2);
  const assigned = schedule.flat();
  const dailyLoads = schedule.map((day) => day.reduce((sum, chapter) => sum + chapter.verseCount, 0));

  assert.equal(schedule.length, 2);
  assert.ok(schedule.every((day) => day.length > 0));
  assert.equal(assigned.length, chapters.length);
  assert.deepEqual(
    assigned.map((chapter) => `${chapter.bookNumber}:${chapter.chapter}`),
    chapters.map((chapter) => `${chapter.bookNumber}:${chapter.chapter}`),
  );
  assert.ok(Math.max(...dailyLoads) - Math.min(...dailyLoads) <= 10);
});

test('reading streak calculation deduplicates dates and counts consecutive days', () => {
  const result = streakMetrics(['2026-01-01', '2026-01-02', '2026-01-02', '2026-01-04']);
  assert.equal(result.longestStreak, 2);
  assert.ok(result.currentStreak >= 0);
});


test('reading journey start retry IDs only acknowledge the same plan', () => {
  assert.equal(isRetryForSameReadingPlan('plan-a', 'plan-a'), true);
  assert.equal(isRetryForSameReadingPlan('plan-a', 'plan-b'), false);
});
