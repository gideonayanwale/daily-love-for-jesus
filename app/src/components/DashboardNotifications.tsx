import { useEffect, useState } from 'react';
import { Bell, Check, Send } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { trpc } from '@/providers/trpc';
import { supabase } from '@/lib/supabase';

export default function DashboardNotifications() {
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.notifications.summary.useQuery(undefined, { refetchInterval: 30_000 });
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState<'announcement' | 'reminder' | 'system'>('announcement');
  const [composerOpen, setComposerOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    const refresh = () => { if (active) void utils.notifications.summary.invalidate(); };
    const subscribe = () => {
      if (!active || channel) return;
      channel = supabase.channel('notifications:all', { config: { private: true } })
        .on('broadcast', { event: 'notification_created' }, refresh)
        .subscribe();
    };
    const unsubscribe = () => {
      if (!channel) return;
      void supabase.removeChannel(channel);
      channel = null;
    };
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) subscribe();
      else unsubscribe();
    });
    void supabase.auth.getSession().then(({ data }) => {
      if (data.session) subscribe();
    });
    return () => {
      active = false;
      authListener.subscription.unsubscribe();
      unsubscribe();
    };
  }, [utils]);

  const markRead = trpc.notifications.markDashboardRead.useMutation({
    onSuccess: () => { void utils.notifications.summary.invalidate(); },
    onError: (error) => toast.error(error.message),
  });
  const send = trpc.notifications.sendBroadcast.useMutation({
    onSuccess: (result) => {
      toast.success(`Announcement sent to ${result.recipientCount} members.`);
      setTitle(''); setBody(''); setComposerOpen(false);
      void utils.notifications.summary.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });
  const items = data?.items ?? [];

  return (
    <section className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-[#0c0c0f]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-5 py-4 dark:border-zinc-800">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"><Bell className="h-5 w-5" /></span>
          <div><h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Notifications</h2><p className="text-xs text-zinc-500 dark:text-zinc-400">{data?.unreadCount ?? 0} unread · live updates</p></div>
        </div>
        {data?.canSend && <button type="button" onClick={() => setComposerOpen((open) => !open)} className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-400"><Send className="h-3.5 w-3.5" />{composerOpen ? 'Close' : 'New announcement'}</button>}
      </div>
      {composerOpen && data?.canSend && (
        <form onSubmit={(event) => { event.preventDefault(); if (title.trim() && body.trim()) send.mutate({ title: title.trim(), body: body.trim(), category }); }} className="space-y-3 border-b border-zinc-100 bg-amber-50/50 p-5 dark:border-zinc-800 dark:bg-amber-950/10">
          <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="Announcement title" aria-label="Announcement title" className="rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-amber-400 dark:border-zinc-700 dark:bg-zinc-900" />
            <select value={category} onChange={(event) => setCategory(event.target.value as typeof category)} className="rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-sm dark:border-zinc-700 dark:bg-zinc-900"><option value="announcement">Announcement</option><option value="reminder">Reminder</option><option value="system">Important update</option></select>
          </div>
          <textarea value={body} onChange={(event) => setBody(event.target.value)} maxLength={3000} rows={3} placeholder="Write a message for all members…" aria-label="Announcement message" className="w-full resize-y rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-amber-400 dark:border-zinc-700 dark:bg-zinc-900" />
          <div className="flex items-center justify-between gap-3"><p className="text-[11px] text-zinc-500">Only Super Admin and Elevated Admin can broadcast.</p><button type="submit" disabled={!title.trim() || !body.trim() || send.isPending} className="rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">{send.isPending ? 'Sending…' : 'Send to everyone'}</button></div>
        </form>
      )}
      <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {isLoading ? <div className="px-5 py-6 text-xs text-zinc-500">Loading notifications…</div> : items.length === 0 ? (
          <div className="px-5 py-7 text-center"><p className="text-sm font-semibold text-zinc-700 dark:text-zinc-200">You’re all caught up</p><p className="mt-1 text-xs text-zinc-500">New ministry announcements will appear here.</p></div>
        ) : items.slice(0, 8).map((item) => (
          <article key={item.id} className={`flex items-start gap-3 px-5 py-3.5 ${item.isRead ? '' : 'bg-amber-50/40 dark:bg-amber-950/10'}`}>
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.isRead ? 'bg-zinc-300 dark:bg-zinc-700' : 'bg-amber-500'}`} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{item.title}</h3><span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] capitalize text-zinc-500 dark:bg-zinc-800">{item.category}</span></div>
              <p className="mt-1 whitespace-pre-wrap text-xs leading-5 text-zinc-600 dark:text-zinc-300">{item.body}</p>
              <p className="mt-1.5 text-[10px] text-zinc-400">{format(new Date(item.createdAt), 'MMM d, yyyy · h:mm a')}</p>
            </div>
            {!item.isRead && <button type="button" onClick={() => markRead.mutate({ id: item.id })} aria-label="Mark notification as read" className="rounded-lg p-2 text-zinc-400 transition hover:bg-emerald-50 hover:text-emerald-700 dark:hover:bg-emerald-950/30"><Check className="h-4 w-4" /></button>}
          </article>
        ))}
      </div>
    </section>
  );
}
