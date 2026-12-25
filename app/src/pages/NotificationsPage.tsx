import { useEffect, useState } from 'react';
import { Bell, CheckCheck, Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/lib/supabase';
import { trpc } from '@/providers/trpc';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';

export default function NotificationsPage() {
  const { user, isSuperAdmin } = useAuth();
  const canSend = Boolean(isSuperAdmin || user?.role === 'elevated_admin');
  const [sendTitle, setSendTitle] = useState('');
  const [sendBody, setSendBody] = useState('');
  const [sendCategory, setSendCategory] = useState<'admin_message' | 'announcement' | 'community' | 'reminder'>('admin_message');
  const query = trpc.notifications.list.useQuery(undefined, { enabled: Boolean(user?.id), refetchInterval: 30_000, refetchOnWindowFocus: true });
  const { data: items = [], refetch: refetchNotifications } = query;
  const sendMutation = trpc.notifications.send.useMutation({
    onSuccess: (result) => {
      toast.success(`Notification sent to ${result.recipientCount} accounts.`);
      setSendTitle('');
      setSendBody('');
      void refetchNotifications();
    },
    onError: (error) => toast.error(error.message),
  });
  const markReadMutation = trpc.notifications.markRead.useMutation({ onSuccess: () => { void refetchNotifications(); } });
  const markAllReadMutation = trpc.notifications.markAllRead.useMutation({ onSuccess: () => { void refetchNotifications(); } });
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    const channel = supabase.channel(`user-notifications:${user.id}`, { config: { private: true } })
      .on('broadcast', { event: 'notification_created' }, () => { void refetchNotifications(); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [user?.id, refetchNotifications]);

  function markRead(id: number) {
    setBusy(id);
    markReadMutation.mutate({ id }, { onSettled: () => setBusy(null) });
  }

  function markAllRead() {
    markAllReadMutation.mutate();
  }

  const unreadCount = items.filter(item => !item.isRead).length;
  return (
    <main className="mx-auto w-full max-w-4xl space-y-5 px-1 py-3 sm:px-0 sm:py-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div><p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">Your account</p><h1 className="mt-1 text-2xl font-bold text-zinc-950 dark:text-white sm:text-3xl">Notifications</h1><p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{unreadCount} unread updates</p></div>
        <Button variant="outline" onClick={() => void markAllRead()} disabled={!unreadCount || markAllReadMutation.isPending}><CheckCheck className="mr-2 h-4 w-4" />Mark all as read</Button>
      </header>
      {canSend && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900 dark:bg-amber-950/20">
          <h2 className="font-semibold text-zinc-900 dark:text-white">Send an admin message</h2>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">Send a personal inbox notification to every registered account. The message is saved in each recipient's notification history.</p>
          <form className="mt-3 space-y-3" onSubmit={(event) => {
            event.preventDefault();
            sendMutation.mutate({ title: sendTitle.trim(), body: sendBody.trim(), sendToAll: true, category: sendCategory });
          }}>
            <input
              aria-label="Message title"
              value={sendTitle}
              onChange={(event) => setSendTitle(event.target.value)}
              maxLength={255}
              required
              placeholder="Message title"
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
            />
            <select
              aria-label="Message category"
              value={sendCategory}
              onChange={(event) => setSendCategory(event.target.value as typeof sendCategory)}
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
            >
              <option value="admin_message">Admin message</option>
              <option value="announcement">Announcement</option>
              <option value="community">Community update</option>
              <option value="reminder">Reminder</option>
            </select>
            <textarea
              aria-label="Message body"
              value={sendBody}
              onChange={(event) => setSendBody(event.target.value)}
              maxLength={10000}
              required
              rows={4}
              placeholder="Write your announcement or admin message…"
              className="w-full resize-y rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-amber-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
            />
            <div className="flex justify-end">
              <Button type="submit" disabled={sendMutation.isPending || !sendTitle.trim() || !sendBody.trim()}>
                {sendMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Send to all users
              </Button>
            </div>
          </form>
        </section>
      )}
      {query.isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-amber-500" /></div> : items.length === 0 ? <div className="rounded-2xl border border-dashed border-zinc-300 p-10 text-center dark:border-zinc-700"><Bell className="mx-auto h-8 w-8 text-zinc-400" /><p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">You’re all caught up. New announcements and account updates will appear here.</p></div> : <div className="space-y-3">{items.map(item => <article key={item.id} className={`rounded-2xl border p-4 shadow-sm transition-colors sm:p-5 ${item.isRead ? 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950' : 'border-amber-300 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/20'}`}><div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold text-zinc-900 dark:text-white">{item.title}</h2>{!item.isRead && <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-white">NEW</span>}</div><p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-700 dark:text-zinc-300">{item.body}</p><p className="mt-3 text-xs capitalize text-zinc-500">{item.category.replace(/_/g, ' ')} · {new Date(item.createdAt).toLocaleString()}</p></div>{!item.isRead && <Button size="sm" variant="outline" disabled={busy === item.id || markReadMutation.isPending} onClick={() => void markRead(item.id)}>{busy === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Mark read'}</Button>}</div></article>)}</div>}
    </main>
  );
}
