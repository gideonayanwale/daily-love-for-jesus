import { Link } from 'react-router';
import { useDeferredValue, useState } from 'react';
import type { ComponentType } from 'react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import {
  Activity,
  ArrowUpRight,
  Bell,
  BookOpen,
  BookOpenCheck,
  Building2,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Database,
  Eye,
  GraduationCap,
  MessageSquare,
  Music,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';

type MetricIcon = ComponentType<{ className?: string }>;

function MetricCard({
  label,
  value,
  icon: Icon,
  detail,
  tone = 'amber',
}: {
  label: string;
  value: number;
  icon: MetricIcon;
  detail?: string;
  tone?: 'amber' | 'blue' | 'green' | 'violet';
}) {
  const tones = {
    amber: 'bg-amber-50 text-amber-800 ring-amber-100 dark:bg-amber-400/10 dark:text-amber-300 dark:ring-amber-400/15',
    blue: 'bg-sky-50 text-sky-800 ring-sky-100 dark:bg-sky-400/10 dark:text-sky-300 dark:ring-sky-400/15',
    green: 'bg-emerald-50 text-emerald-800 ring-emerald-100 dark:bg-emerald-400/10 dark:text-emerald-300 dark:ring-emerald-400/15',
    violet: 'bg-violet-50 text-violet-800 ring-violet-100 dark:bg-violet-400/10 dark:text-violet-300 dark:ring-violet-400/15',
  };

  return (
    <article className="min-w-0 rounded-2xl border border-zinc-200/80 bg-white p-4 shadow-[0_1px_2px_rgba(24,24,27,0.04)] transition-shadow hover:shadow-md dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium leading-5 text-zinc-600 dark:text-zinc-400">{label}</p>
        <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${tones[tone]}`}>
          <Icon aria-hidden="true" className="h-[18px] w-[18px]" />
        </span>
      </div>
      <p className="mt-4 text-2xl font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-white sm:text-[1.8rem]">
        {value.toLocaleString()}
      </p>
      {detail ? <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-500">{detail}</p> : null}
    </article>
  );
}

function SectionHeading({ eyebrow, title, description }: {
  eyebrow?: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="min-w-0">
      {eyebrow ? <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-700 dark:text-amber-400">{eyebrow}</p> : null}
      <h2 className="mt-1 text-base font-semibold tracking-tight text-zinc-950 dark:text-white">{title}</h2>
      {description ? <p className="mt-1 text-sm leading-5 text-zinc-500 dark:text-zinc-400">{description}</p> : null}
    </div>
  );
}

function formatTimestamp(value: Date | string | null | undefined): string {
  if (!value) return 'Not recorded';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not recorded' : date.toLocaleString();
}

export default function SuperAdminDashboard() {
  const { isSuperAdmin } = useAuth();
  const [activitySearch, setActivitySearch] = useState('');
  const deferredSearch = useDeferredValue(activitySearch.trim());
  const [activityOffset, setActivityOffset] = useState(0);

  const userActivity = trpc.userActivity.list.useQuery({
    limit: 25,
    offset: activityOffset,
    search: deferredSearch || undefined,
  }, {
    enabled: isSuperAdmin,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    placeholderData: (previous) => previous,
  });

  const query = trpc.superAdminOverview.useQuery(undefined, {
    enabled: isSuperAdmin,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });

  if (!isSuperAdmin) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
        <section role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          <ShieldCheck className="mb-3 h-6 w-6" aria-hidden="true" />
          <h1 className="font-semibold">Super Admin access required</h1>
          <p className="mt-1 leading-6">This area contains platform-wide account and service information and is restricted to the Super Admin.</p>
        </section>
      </main>
    );
  }

  const metrics = query.data?.metrics;
  const health = query.data?.databaseHealth;
  const isRefreshing = query.isFetching || userActivity.isFetching;
  const updatedAt = query.data?.generatedAt;

  const refreshAll = async () => {
    await Promise.all([query.refetch(), userActivity.refetch()]);
  };

  return (
    <main className="mx-auto w-full max-w-[1440px] space-y-7 px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
      <header className="relative overflow-hidden rounded-[1.75rem] bg-zinc-950 px-5 py-6 text-white shadow-sm sm:px-7 sm:py-8">
        <div aria-hidden="true" className="pointer-events-none absolute -right-12 -top-24 h-72 w-72 rounded-full bg-amber-400/15 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-32 right-1/3 h-64 w-64 rounded-full bg-orange-500/10 blur-3xl" />
        <div className="relative flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Platform control
            </div>
            <h1 className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">Super Admin dashboard</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-zinc-300">
              A clear view of community activity, content, accounts and the services powering Daily Love for Jesus.
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:items-end">
            <Button
              variant="secondary"
              size="sm"
              className="min-h-11 w-full border border-white/10 bg-white text-zinc-900 hover:bg-zinc-100 sm:w-auto"
              onClick={() => void refreshAll()}
              disabled={isRefreshing}
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              Refresh overview
            </Button>
            <p className="text-xs text-zinc-400">
              {updatedAt ? `Data updated ${formatTimestamp(updatedAt)}` : 'Waiting for the first data refresh'}
            </p>
          </div>
        </div>
      </header>

      {query.isLoading ? (
        <section aria-label="Loading platform overview" aria-busy="true" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className="h-32 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950" />
          ))}
        </section>
      ) : query.error ? (
        <section role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          <p className="font-semibold">The platform overview could not be loaded.</p>
          <p className="mt-1 break-words">{query.error.message}</p>
          <Button className="mt-4 min-h-11" size="sm" variant="outline" onClick={() => void query.refetch()}>
            <RefreshCw className="mr-2 h-4 w-4" /> Try again
          </Button>
        </section>
      ) : (
        <>
          <section className="space-y-3" aria-labelledby="people-heading">
            <SectionHeading eyebrow="People & participation" title="Your community at a glance" description="Account and community totals across the platform." />
            <div id="people-heading" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              <MetricCard label="Registered users" value={metrics?.users ?? 0} icon={Users} tone="blue" />
              <MetricCard label="Elevated admins" value={metrics?.elevatedAdmins ?? 0} icon={ShieldCheck} tone="violet" />
              <MetricCard label="Communities" value={metrics?.communities ?? 0} icon={Building2} tone="amber" />
              <MetricCard label="Active communities" value={metrics?.activeCommunities ?? 0} icon={Activity} tone="green" />
              <MetricCard label="Groups & classes" value={metrics?.groups ?? 0} icon={GraduationCap} tone="blue" />
              <MetricCard label="Active memberships" value={metrics?.activeGroupMemberships ?? 0} icon={Users} tone="green" />
            </div>
          </section>

          <section className="space-y-3" aria-labelledby="content-heading">
            <SectionHeading eyebrow="Library & engagement" title="Content across the platform" description="Published resources and activity records available to your users." />
            <div id="content-heading" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              <MetricCard label="Reading records" value={metrics?.readingLogs ?? 0} icon={BookOpenCheck} tone="green" />
              <MetricCard label="Bible translations" value={metrics?.bibleTranslations ?? 0} icon={BookOpen} tone="blue" />
              <MetricCard label="Bible verses" value={metrics?.bibleVerses ?? 0} icon={BookOpen} tone="blue" />
              <MetricCard label="Hymns" value={metrics?.hymns ?? 0} icon={Music} tone="violet" />
              <MetricCard label="Devotionals" value={metrics?.devotionals ?? 0} icon={CalendarClock} tone="amber" />
              <MetricCard label="Chat messages" value={metrics?.chatMessages ?? 0} icon={MessageSquare} tone="violet" />
              <MetricCard label="Notifications" value={metrics?.notifications ?? 0} icon={Bell} tone="amber" />
              <MetricCard label="Anonymous visits" value={metrics?.anonymousVisits ?? 0} icon={Eye} tone="blue" />
            </div>
          </section>

          <section className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]">
            <article className="min-w-0 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <SectionHeading
                  eyebrow="Engagement"
                  title="Individual account activity"
                  description="Reading history and engagement totals. Private study notes and plans are excluded."
                />
                <label className="relative block w-full sm:max-w-xs">
                  <span className="sr-only">Search accounts by name or email</span>
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
                  <input
                    value={activitySearch}
                    onChange={(event) => { setActivitySearch(event.target.value); setActivityOffset(0); }}
                    placeholder="Search accounts"
                    className="min-h-11 w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-9 pr-3 text-sm text-zinc-900 outline-none transition focus:border-amber-500 focus:ring-2 focus:ring-amber-500/15 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </label>
              </div>

              {userActivity.isLoading ? (
                <div aria-live="polite" className="mt-5 space-y-3">
                  {Array.from({ length: 3 }).map((_, index) => <div key={index} className="h-28 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-900" />)}
                </div>
              ) : userActivity.error ? (
                <div role="alert" className="mt-5 rounded-xl bg-rose-50 p-4 text-sm text-rose-700 dark:bg-rose-950/30 dark:text-rose-300">
                  <p>{userActivity.error.message}</p>
                  <Button className="mt-3 min-h-10" size="sm" variant="outline" onClick={() => void userActivity.refetch()}>Retry activity</Button>
                </div>
              ) : (userActivity.data?.items.length ?? 0) === 0 ? (
                <div className="mt-5 rounded-xl border border-dashed border-zinc-200 px-4 py-10 text-center dark:border-zinc-800">
                  <Users className="mx-auto h-7 w-7 text-zinc-400" aria-hidden="true" />
                  <p className="mt-3 text-sm font-medium text-zinc-700 dark:text-zinc-300">No matching accounts</p>
                  <p className="mt-1 text-xs text-zinc-500">Try another name or email address.</p>
                </div>
              ) : (
                <div className="mt-5 space-y-3" aria-live="polite">
                  {userActivity.data?.items.map((account) => (
                    <article key={account.id} className="rounded-xl border border-zinc-100 p-3.5 transition-colors hover:border-zinc-200 dark:border-zinc-800 dark:hover:border-zinc-700 sm:p-4">
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                        <div className="min-w-0">
                          <p className="break-words text-sm font-semibold text-zinc-900 dark:text-zinc-100">{account.name || 'Unnamed account'}</p>
                          <p className="mt-0.5 break-all text-xs text-zinc-500">{account.email || account.id}</p>
                          <p className="mt-2 text-xs capitalize text-zinc-500">
                            {account.role.replace(/_/g, ' ')} <span aria-hidden="true">·</span> {account.lastActivityAt ? `Last active ${formatTimestamp(account.lastActivityAt)}` : 'No reading activity yet'}
                          </p>
                        </div>
                        <div className="grid grid-cols-3 gap-3 rounded-xl bg-zinc-50 px-3 py-2.5 dark:bg-zinc-900 lg:min-w-[250px]">
                          <div><p className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{account.totalSessions.toLocaleString()}</p><p className="text-[11px] text-zinc-500">Sessions</p></div>
                          <div><p className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{account.completionPercent}%</p><p className="text-[11px] text-zinc-500">Completed</p></div>
                          <div><p className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{account.weekSessions.toLocaleString()}</p><p className="text-[11px] text-zinc-500">7 days</p></div>
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 border-t border-zinc-100 pt-3 text-xs text-zinc-500 dark:border-zinc-800">
                        <span>Bible: {account.uniqueBooks} books / {account.uniqueChapters} chapters / {account.totalVersesRead} verses</span>
                        <span>Streak: {account.streakDays} days</span>
                        <span>Devotionals: {account.devotionalSessions}</span>
                        <span>Hymns: {account.hymnSessions}</span>
                        <span>30 days: {account.monthSessions}</span>
                        <span>Reading time: {Math.floor(account.totalSeconds / 60)} min</span>
                        <span>Completed: {account.completedBibleSessions} Bible · {account.completedDevotionalSessions} devotional · {account.completedHymnSessions} hymns</span>
                      </div>
                    </article>
                  ))}
                </div>
              )}

              <div className="mt-5 flex flex-col gap-3 border-t border-zinc-100 pt-4 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-zinc-500">
                  Showing {userActivity.data?.items.length ?? 0} of {(userActivity.data?.total ?? 0).toLocaleString()} accounts
                </p>
                <nav aria-label="Account activity pages" className="flex items-center gap-2">
                  <Button variant="outline" size="sm" className="min-h-10" disabled={activityOffset === 0 || userActivity.isFetching} onClick={() => setActivityOffset((value) => Math.max(0, value - 25))}>
                    <ChevronLeft className="mr-1 h-4 w-4" /> Previous
                  </Button>
                  <Button variant="outline" size="sm" className="min-h-10" disabled={activityOffset + 25 >= (userActivity.data?.total ?? 0) || userActivity.isFetching} onClick={() => setActivityOffset((value) => value + 25)}>
                    Next <ChevronRight className="ml-1 h-4 w-4" />
                  </Button>
                </nav>
              </div>
            </article>

            <div className="space-y-5">
              <article className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
                <div className="flex items-center gap-2">
                  <Database className="h-4 w-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                  <SectionHeading eyebrow="Infrastructure" title="Database health" />
                </div>
                <div className="mt-4 space-y-3">
                  {(['neon', 'supabase'] as const).map((name) => {
                    const item = health?.[name];
                    return (
                      <div key={name} className="flex items-center justify-between gap-3 rounded-xl bg-zinc-50 px-3 py-3 dark:bg-zinc-900">
                        <div className="flex min-w-0 items-center gap-2.5">
                          {item?.connected ? <Wifi className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" /> : <WifiOff className="h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />}
                          <span className="text-sm font-medium capitalize text-zinc-800 dark:text-zinc-200">{name}</span>
                        </div>
                        <span className={`text-right text-xs font-medium ${item?.connected ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                          {item?.connected ? `Connected · ${item.latencyMs ?? '—'} ms` : item?.error ?? 'Status unavailable'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-3 text-xs leading-5 text-zinc-500">Connectivity checks do not confirm that every table, migration or background job is healthy.</p>
              </article>

              <article className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
                <div className="flex items-center justify-between gap-3">
                  <SectionHeading eyebrow="Audit trail" title="Recent admin events" description="The latest 12 recorded administrative actions." />
                  <span className="rounded-lg bg-zinc-100 px-2 py-1 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">12 max</span>
                </div>
                <div className="mt-3 divide-y divide-zinc-100 dark:divide-zinc-800">
                  {(query.data?.recentAuditEvents ?? []).length === 0 ? (
                    <p className="py-5 text-sm text-zinc-500">No audit events recorded yet.</p>
                  ) : query.data?.recentAuditEvents.map((event) => (
                    <div key={event.id} className="flex items-start justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium capitalize text-zinc-800 dark:text-zinc-200">{event.action.replace(/_/g, ' ')}</p>
                        <p className="mt-1 break-all text-xs text-zinc-500">{event.resourceType}{event.resourceId ? ` · ${event.resourceId}` : ''}</p>
                      </div>
                      <time className="shrink-0 text-right text-[11px] text-zinc-500">{formatTimestamp(event.occurredAt)}</time>
                    </div>
                  ))}
                </div>
              </article>
            </div>
          </section>

          <section className="space-y-3">
            <SectionHeading eyebrow="Management" title="Administration shortcuts" description="Jump directly to the tools used to manage people, teaching and daily content." />
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                { to: '/admin/roles', title: 'Roles & community owners', description: 'Manage elevated access and community ownership.', icon: ShieldCheck },
                { to: '/admin/teachers', title: 'Teacher assignments', description: 'Review class and teacher assignments.', icon: GraduationCap },
                { to: '/admin/devotionals', title: 'Devotional administration', description: 'Prepare, review and publish devotional entries.', icon: CalendarClock },
                { to: '/admin/devotionals', title: 'Visitor & content tools', description: 'Open visitor records and platform content tools.', icon: Eye },
              ].map((item) => (
                <Link key={item.title} to={item.to} className="group flex min-h-[116px] items-start gap-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm transition-all hover:-translate-y-0.5 hover:border-amber-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-amber-500/50">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-800 dark:bg-amber-400/10 dark:text-amber-300">
                    <item.icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      {item.title}
                      <ArrowUpRight className="h-4 w-4 shrink-0 text-zinc-400 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
                    </span>
                    <span className="mt-1 block text-xs leading-5 text-zinc-500">{item.description}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        </>
      )}

      <footer className="flex flex-col gap-1 border-t border-zinc-200 pt-4 text-xs text-zinc-500 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between">
        <span>Platform overview refreshes every 30 seconds.</span>
        <span>{updatedAt ? `Last successful refresh: ${formatTimestamp(updatedAt)}` : 'No successful refresh recorded yet.'}</span>
      </footer>
    </main>
  );
}
