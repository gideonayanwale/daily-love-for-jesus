import { Link } from 'react-router';
import { useState } from 'react';
import type { ComponentType } from 'react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import {
  Activity, BookOpenCheck, Building2, Database, GraduationCap,
  RefreshCw, ShieldCheck, Users, Wifi, WifiOff, Music, MessageSquare, Bell, Eye,
} from 'lucide-react';

function MetricCard({ label, value, icon: Icon }: {
  label: string;
  value: number | null;
  icon: ComponentType<{ className?: string }>;
}) {
  return (
    <article className="min-w-0 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400 sm:text-sm">{label}</p>
        <span className="rounded-xl bg-amber-50 p-2 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="mt-3 text-2xl font-semibold tabular-nums text-zinc-950 dark:text-white sm:text-3xl">{value === null ? 'Unavailable' : value.toLocaleString()}</p>
    </article>
  );
}

export default function SuperAdminDashboard() {
  const { isSuperAdmin } = useAuth();
  const [activitySearch, setActivitySearch] = useState('');
  const [activityOffset, setActivityOffset] = useState(0);
  const [selectedActivityUserId, setSelectedActivityUserId] = useState<string | null>(null);
  const userActivity = trpc.userActivity.list.useQuery({ limit: 25, offset: activityOffset, search: activitySearch.trim() || undefined }, {
    enabled: isSuperAdmin,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  const accountActivityDetail = trpc.userActivity.detail.useQuery(
    { userId: selectedActivityUserId ?? '', limit: 30, offset: 0 },
    { enabled: isSuperAdmin && Boolean(selectedActivityUserId), refetchInterval: 30_000, refetchOnWindowFocus: true },
  );
  const query = trpc.superAdminOverview.useQuery(undefined, {
    enabled: isSuperAdmin,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });

  if (!isSuperAdmin) {
    return <div className="mx-auto max-w-2xl rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">Super Admin access is required to view application-wide monitoring.</div>;
  }

  const metrics = query.data?.metrics;
  const health = query.data?.databaseHealth;
  const schemaHealth = query.data?.schemaHealth;

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-3 py-4 sm:px-6 sm:py-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">Platform control</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-zinc-950 dark:text-white sm:text-3xl">Super Admin Overview</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">Application activity, database health and administrative events.</p>
        </div>
        <Button variant="outline" size="sm" className="w-full sm:w-auto" onClick={() => void query.refetch()} disabled={query.isFetching}>
          <RefreshCw className={`mr-2 h-4 w-4 ${query.isFetching ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </header>

      {query.isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 7 }).map((_, index) => <div key={index} className="h-28 animate-pulse rounded-2xl bg-zinc-100 dark:bg-zinc-900" />)}
        </div>
      ) : query.error ? (
        <section role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          <p className="font-semibold">Overview data could not be loaded.</p>
          <p className="mt-1">{query.error.message}</p>
          <Button className="mt-3" size="sm" variant="outline" onClick={() => void query.refetch()}>Try again</Button>
        </section>
      ) : (
        <>
          <section aria-label="Application metrics" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            <MetricCard label="Registered users" value={metrics?.users ?? null} icon={Users} />
            <MetricCard label="Elevated admins" value={metrics?.elevatedAdmins ?? null} icon={ShieldCheck} />
            <MetricCard label="Communities" value={metrics?.communities ?? null} icon={Building2} />
            <MetricCard label="Active communities" value={metrics?.activeCommunities ?? null} icon={Activity} />
            <MetricCard label="Groups / classes" value={metrics?.groups ?? null} icon={GraduationCap} />
            <MetricCard label="Active memberships" value={metrics?.activeGroupMemberships ?? null} icon={Users} />
            <MetricCard label="Reading records" value={metrics?.readingLogs ?? null} icon={BookOpenCheck} />
            <MetricCard label="Bible translations" value={metrics?.bibleTranslations ?? null} icon={BookOpenCheck} />
            <MetricCard label="Bible verses" value={metrics?.bibleVerses ?? null} icon={BookOpenCheck} />
            <MetricCard label="Hymns" value={metrics?.hymns ?? null} icon={Music} />
            <MetricCard label="Devotionals" value={metrics?.devotionals ?? null} icon={BookOpenCheck} />
            <MetricCard label="Chat messages" value={metrics?.chatMessages ?? null} icon={MessageSquare} />
            <MetricCard label="Notifications" value={metrics?.notifications ?? null} icon={Bell} />
            <MetricCard label="Anonymous visits" value={metrics?.anonymousVisits ?? null} icon={Eye} />
          </section>
          {Object.keys(query.data?.metricErrors ?? {}).length > 0 && (
            <section role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <p className="font-semibold">Some metrics could not be retrieved.</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {Object.entries(query.data?.metricErrors ?? {}).map(([key, message]) => (
                  <li key={key}><span className="font-medium">{key.replace(/([A-Z])/g, ' $1').toLowerCase()}:</span> {message}</li>
                ))}
              </ul>
            </section>
          )}

          <section className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-semibold text-zinc-950 dark:text-white">Individual account activity</h2>
                <p className="mt-1 text-xs text-zinc-500">Reading history and engagement totals. Private study notes and plans are excluded.</p>
              </div>
              <input
                aria-label="Search accounts"
                value={activitySearch}
                onChange={(event) => { setActivitySearch(event.target.value); setActivityOffset(0); }}
                placeholder="Search name or email"
                className="w-full rounded-xl border border-zinc-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-amber-500 sm:max-w-xs dark:border-zinc-700"
              />
            </div>
            {userActivity.isLoading ? (
              <p className="py-6 text-sm text-zinc-500">Loading account activity…</p>
            ) : userActivity.error ? (
              <p role="alert" className="py-6 text-sm text-rose-600">{userActivity.error.message}</p>
            ) : (userActivity.data?.items.length ?? 0) === 0 ? (
              <p className="py-6 text-sm text-zinc-500">No matching accounts found.</p>
            ) : (
              <div className="mt-4 space-y-3">
                {userActivity.data?.items.map((account) => (
                  <article key={account.id} className="rounded-xl border border-zinc-100 p-3 dark:border-zinc-800">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-semibold text-zinc-900 dark:text-zinc-100">{account.name || 'Unnamed account'}</p>
                        <p className="break-all text-xs text-zinc-500">{account.email || account.id}</p>
                        <p className="mt-1 text-xs capitalize text-zinc-500">{account.role.replace(/_/g, ' ')} · {account.lastActivityAt ? `Last active ${new Date(account.lastActivityAt).toLocaleString()}` : 'No reading activity yet'}</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => setSelectedActivityUserId((current) => current === account.id ? null : account.id)}>
                        {selectedActivityUserId === account.id ? 'Hide history' : 'View history'}
                      </Button>
                      <div className="grid grid-cols-3 gap-2 text-right sm:min-w-[280px]">
                        <div><p className="text-base font-semibold tabular-nums">{account.totalSessions}</p><p className="text-[11px] text-zinc-500">Sessions</p></div>
                        <div><p className="text-base font-semibold tabular-nums">{account.completionPercent}%</p><p className="text-[11px] text-zinc-500">Completed</p></div>
                        <div><p className="text-base font-semibold tabular-nums">{account.weekSessions}</p><p className="text-[11px] text-zinc-500">7 days</p></div>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-500">
                      <span>Bible: {account.uniqueBooks} books / {account.uniqueChapters} chapters / {account.totalVersesRead} verses</span>
                      <span>Streak: {account.streakDays} days</span>
                      <span>Devotionals: {account.devotionalSessions}</span>
                      <span>Hymns: {account.hymnSessions}</span>
                      <span>30 days: {account.monthSessions}</span>
                      <span>Time: {Math.floor(account.totalSeconds / 60)} min</span><span>Completed: {account.completedBibleSessions} Bible · {account.completedDevotionalSessions} devotional · {account.completedHymnSessions} hymns</span>
                    </div>
                  </article>
                ))}
              </div>
            )}
            {selectedActivityUserId ? (
              <section aria-label="Selected account reading history" className="mt-4 rounded-xl border border-amber-200 bg-amber-50/50 p-3 dark:border-amber-900 dark:bg-amber-950/10">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Detailed activity history</h3>
                  <Button size="sm" variant="ghost" onClick={() => setSelectedActivityUserId(null)}>Close</Button>
                </div>
                {accountActivityDetail.isLoading ? (
                  <p className="py-4 text-xs text-zinc-500">Loading activity history…</p>
                ) : accountActivityDetail.error ? (
                  <p role="alert" className="py-4 text-xs text-rose-600">{accountActivityDetail.error.message}</p>
                ) : accountActivityDetail.data?.items.length ? (
                  <div className="mt-2 divide-y divide-zinc-200 dark:divide-zinc-800">
                    {accountActivityDetail.data.items.map((item) => (
                      <article key={item.id} className="py-3 text-xs">
                        <p className="font-semibold capitalize text-zinc-900 dark:text-zinc-100">
                          {item.contentType === 'bible_chapter'
                            ? `${item.bookName ?? (item.bookNumber ? `Book ${item.bookNumber}` : 'Bible')} · Chapter ${item.chapter ?? '—'}`
                            : `${item.contentType.replace(/_/g, ' ')} · ${item.contentId}`}
                        </p>
                        <p className="mt-1 text-zinc-500">
                          {item.contentType === 'bible_chapter' ? `${item.translationCode ?? 'Translation not captured'} · ${item.startVerse && item.endVerse ? `Verses ${item.startVerse}–${item.endVerse}` : 'Verse range not captured'} · ${item.versesRead} verses` : `${item.scrollDepth ?? 0}% viewed`}
                          {' · '}{Math.floor(item.timeSpent / 60)} min
                        </p>
                        <time className="mt-1 block text-zinc-500">{new Date(item.completedAt).toLocaleString()}</time>
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="py-4 text-xs text-zinc-500">No activity records are available for this account.</p>
                )}
              </section>
            ) : null}
            <div className="mt-4 flex items-center justify-between gap-3">
              <p className="text-xs text-zinc-500">Showing {userActivity.data?.items.length ?? 0} of {userActivity.data?.total ?? 0} accounts</p>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={activityOffset === 0 || userActivity.isFetching} onClick={() => setActivityOffset((value) => Math.max(0, value - 25))}>Previous</Button>
                <Button variant="outline" size="sm" disabled={activityOffset + 25 >= (userActivity.data?.total ?? 0) || userActivity.isFetching} onClick={() => setActivityOffset((value) => value + 25)}>Next</Button>
              </div>
            </div>
          </section>

          <section className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
            <article className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-amber-700 dark:text-amber-400" />
                <h2 className="font-semibold text-zinc-950 dark:text-white">Database health</h2>
              </div>
              <div className="mt-4 space-y-3">
                {(['neon', 'supabase'] as const).map((name) => {
                  const item = health?.[name];
                  return (
                    <div key={name} className="flex items-center justify-between gap-3 rounded-xl bg-zinc-50 px-3 py-3 dark:bg-zinc-900">
                      <div className="flex min-w-0 items-center gap-2">
                        {item?.connected ? <Wifi className="h-4 w-4 text-emerald-600" /> : <WifiOff className="h-4 w-4 text-rose-600" />}
                        <span className="text-sm font-medium capitalize text-zinc-800 dark:text-zinc-200">{name}</span>
                      </div>
                      <span className={`text-xs font-medium ${item?.connected ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                        {item?.connected ? `Connected · ${item.latencyMs ?? '—'} ms` : item?.error ?? 'Unknown'}
                      </span>
                    </div>
                  );
                })}
              </div>
              {schemaHealth && (['neon', 'supabase'] as const).map((name) => {
                const item = schemaHealth[name];
                return (
                  <div key={name} className="mt-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
                    <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{name} schema</p>
                    {!item.checked ? (
                      <p className="mt-1 text-xs text-rose-600">Schema inspection unavailable.</p>
                    ) : item.missingTables.length === 0 ? (
                      <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">Required dashboard tables present.</p>
                    ) : (
                      <div className="mt-1 text-xs text-rose-700 dark:text-rose-400">
                        Missing tables: {item.missingTables.join(', ')}
                      </div>
                    )}
                  </div>
                );
              })}
              <p className="mt-3 text-xs text-zinc-500">Connectivity and required table presence are checked separately.</p>
            </article>

            <article className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold text-zinc-950 dark:text-white">Recent administrative events</h2>
                <span className="text-xs text-zinc-500">Latest 12</span>
              </div>
              <div className="mt-3 divide-y divide-zinc-100 dark:divide-zinc-800">
                {query.data?.recentAuditEventsError ? (
                  <p role="alert" className="py-5 text-sm text-rose-600">{query.data.recentAuditEventsError}</p>
                ) : (query.data?.recentAuditEvents ?? []).length === 0 ? (
                  <p className="py-5 text-sm text-zinc-500">No audit events recorded yet.</p>
                ) : query.data?.recentAuditEvents.map((event) => (
                  <div key={event.id} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-zinc-800 dark:text-zinc-200">{event.action.replace(/_/g, ' ')}</p>
                      <p className="mt-0.5 truncate text-xs text-zinc-500">{event.resourceType}{event.resourceId ? ` · ${event.resourceId}` : ''}</p>
                    </div>
                    <time className="shrink-0 text-right text-xs text-zinc-500">{event.occurredAt.toLocaleString()}</time>
                  </div>
                ))}
              </div>
            </article>
          </section>

          <section className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950 sm:p-5">
            <h2 className="font-semibold text-zinc-950 dark:text-white">Administration shortcuts</h2>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <Link className="rounded-xl border border-zinc-200 p-3 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900" to="/admin/roles">User roles & community owners</Link>
              <Link className="rounded-xl border border-zinc-200 p-3 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900" to="/admin/teachers">Teacher assignments</Link>
              <Link className="rounded-xl border border-zinc-200 p-3 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900" to="/admin/devotionals">Devotional administration</Link>
              <Link className="rounded-xl border border-zinc-200 p-3 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900" to="/admin/devotionals">Visitor log and platform content tools</Link>
            </div>
          </section>
        </>
      )}
      <p className="text-right text-xs text-zinc-500">Auto-refreshes every 30 seconds{query.data?.generatedAt ? ` · Updated ${new Date(query.data.generatedAt).toLocaleTimeString()}` : ''}</p>
    </main>
  );
}
