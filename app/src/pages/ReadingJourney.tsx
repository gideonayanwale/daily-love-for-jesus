import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { trpc } from '@/providers/trpc';
import { BookMarked, CalendarDays, CheckCircle2, Flame, Pause, Play, BookOpen, Bookmark } from 'lucide-react';
import { toast } from 'sonner';

type ReadingItem = { bookNumber: number; bookName: string; chapter: number; verseCount: number };
type Plan = { id: string; slug: string; name: string; scope: string; durationDays: number; description: string | null };
type ReadingDay = { dayNumber: number; scheduledDate: string | Date; readings: ReadingItem[]; status: string };
type ActivePlan = { planName: string; durationDays: number; dayNumber: number; startDate: string | Date; completedDays: number; status: 'active' | 'paused'; days: ReadingDay[] };
type DailyActivity = { date: string; chapters: number };
type BookMetric = { bookNumber: number; name: string; chapters: number };
type NeverReadBook = { bookNumber: number; name: string };
type ReadingAnalytics = { booksRead: number; booksCompleted: number; chaptersRead: number; versesRead: number; currentStreak: number; longestStreak: number; savedPassages: number; weeklyChapters: number; monthlyChapters: number; dailyActivity: DailyActivity[]; mostReadBooks: BookMetric[]; leastReadBooks: BookMetric[]; neverRead: NeverReadBook[] };

export default function ReadingJourney() {
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const catalogQuery = trpc.readingJourney.catalog.useQuery();
  const activeQuery = trpc.readingJourney.active.useQuery(undefined, { refetchInterval: 30000 });
  const analyticsQuery = trpc.readingJourney.analytics.useQuery(undefined, { refetchInterval: 30000 });
  const [showPlanPicker, setShowPlanPicker] = useState(false);
  const catalog = (catalogQuery.data ?? []) as Plan[];
  const active = activeQuery.data as ActivePlan | null | undefined;
  const analytics = analyticsQuery.data as ReadingAnalytics | undefined;

  const startPlan = trpc.readingJourney.start.useMutation({
    onSuccess: async () => {
      await Promise.all([utils.readingJourney.active.invalidate(), utils.readingJourney.analytics.invalidate()]);
      setShowPlanPicker(false);
      toast.success('Your reading plan has started.');
    },
    onError: (error) => toast.error(error.message),
  });
  const pausePlan = trpc.readingJourney.pause.useMutation({
    onSuccess: () => utils.readingJourney.active.invalidate(),
    onError: (error) => toast.error(error.message),
  });
  const resumePlan = trpc.readingJourney.resume.useMutation({
    onSuccess: () => utils.readingJourney.active.invalidate(),
    onError: (error) => toast.error(error.message),
  });
  const completeChapter = trpc.readingJourney.completeChapter.useMutation({
    onSuccess: async (result) => {
      await Promise.all([utils.readingJourney.active.invalidate(), utils.readingJourney.analytics.invalidate()]);
      toast.success(result.alreadyCompleted ? 'This chapter was already counted.' : 'Chapter marked as read.');
    },
    onError: (error) => toast.error(error.message),
  });

  const today = active?.days.find((day) => day.dayNumber === active.dayNumber);
  const todayReadings = (today?.readings ?? []) as ReadingItem[];
  const dailyActivity = analytics?.dailyActivity ?? [];
  const maxActivity = Math.max(1, ...dailyActivity.map((day) => day.chapters));

  const planProgress = useMemo(() => {
    if (!active) return 0;
    return active.durationDays ? Math.round((active.completedDays / active.durationDays) * 100) : 0;
  }, [active]);

  return (
    <div className="space-y-6">
      <header className="rounded-3xl border border-amber-100 bg-gradient-to-br from-amber-50 via-white to-orange-50 p-6 dark:border-zinc-800 dark:from-zinc-900 dark:via-zinc-900 dark:to-zinc-950">
        <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300"><BookMarked className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-[0.18em]">Personal Bible study</span></div>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Reading Journey</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-600 dark:text-zinc-300">Choose a reading plan, keep your history and follow your progress through Scripture.</p>
      </header>

      {active && !showPlanPicker ? (
        <section className="rounded-3xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">Current plan</p><h2 className="mt-1 text-xl font-bold">{active.planName}</h2><p className="mt-1 text-xs text-zinc-500">Day {active.dayNumber} of {active.durationDays} · Started {new Date(active.startDate).toLocaleDateString()}</p></div>
            <div className="flex gap-2"><button onClick={() => setShowPlanPicker(true)} className="rounded-lg border px-3 py-2 text-xs dark:border-zinc-700">Change plan</button>{active.status === 'active' ? <button onClick={() => pausePlan.mutate()} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs dark:border-zinc-700"><Pause className="h-3.5 w-3.5" />Pause</button> : <button onClick={() => resumePlan.mutate()} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs dark:border-zinc-700"><Play className="h-3.5 w-3.5" />Resume</button>}</div>
          </div>
          <div className="mt-5 h-2 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"><div className="h-full rounded-full bg-amber-500" style={{ width: `${planProgress}%` }} /></div>
          <p className="mt-2 text-xs text-zinc-500">{active.completedDays} of {active.durationDays} scheduled days completed ({planProgress}%).</p>
          <div className="mt-5 border-t border-zinc-100 pt-4 dark:border-zinc-800">
            <div className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-amber-600" /><h3 className="font-semibold">Today's reading</h3></div>
            {todayReadings.length ? (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {todayReadings.map((item) => (
                  <div key={`${item.bookNumber}:${item.chapter}`} className="flex items-center justify-between gap-3 rounded-xl bg-zinc-50 p-3 dark:bg-zinc-800/70">
                    <div><p className="text-sm font-semibold">{item.bookName} {item.chapter}</p><p className="text-xs text-zinc-500">{item.verseCount} verses</p></div>
                    <div className="flex gap-2"><button onClick={() => navigate(`/bible/${item.bookNumber}/${item.chapter}`)} className="rounded-lg border px-2.5 py-2 text-xs dark:border-zinc-700">Read</button><button onClick={() => completeChapter.mutate({ bookNumber: item.bookNumber, chapter: item.chapter })} className="rounded-lg bg-amber-500 px-2.5 py-2 text-xs font-semibold text-zinc-950"><CheckCircle2 className="h-4 w-4" /></button></div>
                  </div>
                ))}
              </div>
            ) : <p className="mt-3 text-sm text-zinc-500">No scheduled chapters for today. Check the next reading day below.</p>}
          </div>
          {active.days?.length > 1 && <div className="mt-5 border-t border-zinc-100 pt-4 dark:border-zinc-800"><h3 className="font-semibold">Upcoming readings</h3><div className="mt-3 grid gap-2 sm:grid-cols-2">{active.days.filter((day) => day.dayNumber !== active.dayNumber).map((day) => <div key={day.dayNumber} className="rounded-xl border p-3 dark:border-zinc-800"><p className="text-xs font-semibold">Day {day.dayNumber} · {new Date(day.scheduledDate).toLocaleDateString()}</p><p className="mt-1 text-xs leading-5 text-zinc-500">{(day.readings as ReadingItem[]).map((item) => `${item.bookName} ${item.chapter}`).join(', ')}</p></div>)}</div></div>}
        </section>
      ) : (
        <section className="rounded-3xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Choose your reading plan</h2><p className="mt-1 text-sm text-zinc-500">Starting a new plan preserves your previous reading history.</p></div>{active && <button onClick={() => setShowPlanPicker(false)} className="rounded-lg border px-3 py-2 text-xs dark:border-zinc-700">Keep current plan</button>}</div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {catalog.map((plan) => (
              <article key={plan.id} className="rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800">
                <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">{plan.scope.replaceAll('_', ' ')}</p>
                <h3 className="mt-2 font-semibold">{plan.name}</h3><p className="mt-1 text-xs text-zinc-500">{plan.durationDays} days</p>
                <p className="mt-2 min-h-10 text-xs leading-5 text-zinc-500">{plan.description}</p>
                <button disabled={startPlan.isPending} onClick={() => startPlan.mutate({ planId: plan.id })} className="mt-4 w-full rounded-xl bg-amber-500 px-3 py-2.5 text-sm font-semibold text-zinc-950">Start plan</button>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric icon={<BookOpen className="h-4 w-4" />} label="Books read" value={analytics?.booksRead ?? 0} detail={`${analytics?.booksCompleted ?? 0} completed`} />
        <Metric icon={<CheckCircle2 className="h-4 w-4" />} label="Chapters read" value={analytics?.chaptersRead ?? 0} detail={`${analytics?.versesRead ?? 0} verses covered`} />
        <Metric icon={<Flame className="h-4 w-4" />} label="Current streak" value={analytics?.currentStreak ?? 0} detail={`Longest: ${analytics?.longestStreak ?? 0} days`} />
        <Metric icon={<CalendarDays className="h-4 w-4" />} label="This week" value={analytics?.weeklyChapters ?? 0} detail="Chapters completed" />
        <Metric icon={<BookOpen className="h-4 w-4" />} label="This month" value={analytics?.monthlyChapters ?? 0} detail="Chapters completed" />
        <Metric icon={<Bookmark className="h-4 w-4" />} label="Saved passages" value={analytics?.savedPassages ?? 0} detail="Bookmarks, not reading completions" />
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="font-semibold">Daily reading activity</h2><p className="mt-1 text-xs text-zinc-500">Completed chapters over the last 30 days.</p>
          <div className="mt-5 flex h-32 items-end gap-1">{dailyActivity.map((day: any) => <div key={day.date} title={`${day.date}: ${day.chapters} chapters`} className="min-w-0 flex-1 rounded-t bg-amber-400/80" style={{ height: `${Math.max(4, (day.chapters / maxActivity) * 100)}%` }} />)}</div>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="font-semibold">Reading coverage</h2><p className="mt-1 text-xs text-zinc-500">Books with activity and books not yet started.</p>
          <div className="mt-4 flex items-center justify-between"><span className="text-sm text-zinc-500">Books read at least once</span><strong>{analytics?.booksRead ?? 0} / 66</strong></div>
          <div className="mt-2 h-2 rounded-full bg-zinc-100 dark:bg-zinc-800"><div className="h-2 rounded-full bg-amber-500" style={{ width: `${Math.min(100, ((analytics?.booksRead ?? 0) / 66) * 100)}%` }} /></div>
          <div className="mt-4 flex flex-wrap gap-2">{(analytics?.neverRead ?? []).slice(0, 12).map((book) => <span key={book.bookNumber} className="rounded-full bg-zinc-100 px-2.5 py-1 text-[11px] dark:bg-zinc-800">{book.name}</span>)}</div>
        </div>
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <BookList title="Most-read books" books={analytics?.mostReadBooks ?? []} />
        <BookList title="Least-read books" books={analytics?.leastReadBooks ?? []} />
      </section>
      <p className="text-[11px] leading-5 text-zinc-500">A chapter is counted only when you explicitly mark it as read. Verse totals represent the verse count of completed chapters, not individual verse-by-verse tracking. Saved passages are reported separately.</p>
    </div>
  );
}

function Metric({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: number; detail: string }) {
  return <div className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"><div className="flex items-center gap-2 text-amber-700 dark:text-amber-300">{icon}<span className="text-xs font-semibold">{label}</span></div><p className="mt-3 text-2xl font-bold tabular-nums">{value.toLocaleString()}</p><p className="mt-1 text-[11px] text-zinc-500">{detail}</p></div>;
}
function BookList({ title, books }: { title: string; books: BookMetric[] }) {
  return <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900"><h2 className="font-semibold">{title}</h2><div className="mt-3 space-y-2">{books.length ? books.map((book) => <div key={book.name} className="flex items-center justify-between text-sm"><span>{book.name}</span><span className="text-xs text-zinc-500">{book.chapters} chapters</span></div>) : <p className="text-sm text-zinc-500">No reading data yet.</p>}</div></div>;
}
