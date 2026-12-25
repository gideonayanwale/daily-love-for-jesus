import { useEffect, useState } from 'react';
import { Bell, CheckCheck, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';

type Notification = { id: number; title: string; body: string; category: string; resource_type: string | null; resource_id: string | null; is_read: boolean; created_at: string; };

export default function NotificationsPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);

  async function load() {
    if (!user?.id) return;
    const { data, error } = await supabase.from('notifications')
      .select('id,title,body,category,resource_type,resource_id,is_read,created_at')
      .order('created_at', { ascending: false }).limit(100);
    if (error) toast.error(error.message);
    setItems((data ?? []) as Notification[]);
    setLoading(false);
  }

  useEffect(() => { void load(); }, [user?.id]);

  useEffect(() => {
    if (!user?.id) return;
    const channel = supabase.channel(`user-notifications:${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${user.id}` }, () => { void load(); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [user?.id]);

  async function markRead(id: number) {
    setBusy(id);
    const { error } = await supabase.from('notifications').update({ is_read: true }).eq('id', id);
    setBusy(null);
    if (error) return toast.error(error.message);
    setItems(current => current.map(item => item.id === id ? { ...item, is_read: true } : item));
  }

  async function markAllRead() {
    if (!user?.id) return;
    const unread = items.filter(item => !item.is_read);
    if (!unread.length) return;
    const { error } = await supabase.from('notifications').update({ is_read: true }).eq('user_id', user.id).eq('is_read', false);
    if (error) return toast.error(error.message);
    setItems(current => current.map(item => ({ ...item, is_read: true })));
  }

  const unreadCount = items.filter(item => !item.is_read).length;
  return (
    <main className="mx-auto w-full max-w-4xl space-y-5 px-1 py-3 sm:px-0 sm:py-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div><p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">Your account</p><h1 className="mt-1 text-2xl font-bold text-zinc-950 dark:text-white sm:text-3xl">Notifications</h1><p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{unreadCount} unread updates</p></div>
        <Button variant="outline" onClick={() => void markAllRead()} disabled={!unreadCount}><CheckCheck className="mr-2 h-4 w-4" />Mark all as read</Button>
      </header>
      {loading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-amber-500" /></div> : items.length === 0 ? <div className="rounded-2xl border border-dashed border-zinc-300 p-10 text-center dark:border-zinc-700"><Bell className="mx-auto h-8 w-8 text-zinc-400" /><p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">You’re all caught up. New announcements and account updates will appear here.</p></div> : <div className="space-y-3">{items.map(item => <article key={item.id} className={`rounded-2xl border p-4 shadow-sm transition-colors sm:p-5 ${item.is_read ? 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950' : 'border-amber-300 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/20'}`}><div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold text-zinc-900 dark:text-white">{item.title}</h2>{!item.is_read && <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-white">NEW</span>}</div><p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-zinc-700 dark:text-zinc-300">{item.body}</p><p className="mt-3 text-xs capitalize text-zinc-500">{item.category.replace(/_/g, ' ')} · {new Date(item.created_at).toLocaleString()}</p></div>{!item.is_read && <Button size="sm" variant="outline" disabled={busy === item.id} onClick={() => void markRead(item.id)}>{busy === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Mark read'}</Button>}</div></article>)}</div>}
    </main>
  );
}
