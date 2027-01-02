import { useCallback, useEffect, useState } from 'react';
import { Archive, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getSupabaseAccessToken } from '@/lib/supabase';

type ArchiveStatus = 'pending' | 'uploaded' | 'failed';
type ArchiveRecord = {
  message_id: number;
  channel_type: string;
  channel_id: string;
  storage_provider: string;
  storage_public_id: string | null;
  checksum: string | null;
  file_size_bytes: number;
  status: ArchiveStatus;
  attempt_count: number;
  last_error: string | null;
  archived_at: string | null;
  next_retry_at: string | null;
  updated_at: string;
};

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

function formatDate(value: string | null | undefined): string {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not recorded' : date.toLocaleString();
}

export default function ChatArchiveMonitor() {
  const [status, setStatus] = useState<ArchiveStatus | 'all'>('all');
  const [records, setRecords] = useState<ArchiveRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [restoringMessageId, setRestoringMessageId] = useState<number | null>(null);

  const restoreMessage = async (messageId: number) => {
    if (!window.confirm(`Restore archived message #${messageId} into its original chat? It will receive a new seven-day retention window.`)) return;
    setRestoringMessageId(messageId);
    try {
      const token = await getSupabaseAccessToken();
      if (!token) throw new Error('Your authenticated session could not be confirmed.');
      const response = await fetch(`${API_BASE}/api/chat/archives/messages/${messageId}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        credentials: 'include',
      });
      if (!response.ok) throw new Error((await response.text()).slice(0, 240) || 'Archive restore failed.');
      await loadRecords();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to restore this archived message.');
    } finally {
      setRestoringMessageId(null);
    }
  };

  const loadRecords = useCallback(async (signal?: AbortSignal) => {
    setIsLoading(true);
    setError(null);
    try {
      const token = await getSupabaseAccessToken();
      if (!token) throw new Error('Your authenticated session could not be confirmed.');
      const query = status === 'all' ? '' : `?status=${encodeURIComponent(status)}`;
      const response = await fetch(`${API_BASE}/api/chat/archives/monitor${query}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        credentials: 'include',
        signal,
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(detail.slice(0, 240) || `Archive monitor request failed (HTTP ${response.status}).`);
      }
      const payload = await response.json() as unknown;
      if (!Array.isArray(payload)) throw new Error('The archive monitor returned an unexpected response.');
      setRecords(payload as ArchiveRecord[]);
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError') return;
      setError(cause instanceof Error ? cause.message : 'Unable to load archive records.');
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, [status]);

  useEffect(() => {
    const controller = new AbortController();
    void loadRecords(controller.signal);
    return () => controller.abort();
  }, [loadRecords]);

  const statusTone: Record<ArchiveStatus, string> = {
    pending: 'bg-amber-50 text-amber-800 dark:bg-amber-400/10 dark:text-amber-300',
    uploaded: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-300',
    failed: 'bg-rose-50 text-rose-800 dark:bg-rose-400/10 dark:text-rose-300',
  };

  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 sm:p-5" aria-labelledby="chat-archive-monitor-title">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-800 dark:bg-amber-400/10 dark:text-amber-300">
            <Archive className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h2 id="chat-archive-monitor-title" className="text-base font-semibold text-zinc-950 dark:text-white">Chat archive monitor</h2>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">Cloudinary archive verification and retry status. Message contents are not shown here.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="chat-archive-status">Filter archive status</label>
          <select id="chat-archive-status" value={status} onChange={(event) => setStatus(event.target.value as ArchiveStatus | 'all')} className="min-h-10 rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="uploaded">Uploaded</option>
            <option value="failed">Failed</option>
          </select>
          <Button type="button" size="sm" variant="outline" className="min-h-10" onClick={() => void loadRecords()} disabled={isLoading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          {error}
        </div>
      ) : isLoading ? (
        <div className="mt-4 space-y-2" aria-busy="true" aria-label="Loading archive records">
          {[0, 1, 2].map((item) => <div key={item} className="h-16 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-900" />)}
        </div>
      ) : records.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-zinc-200 px-4 py-8 text-center text-sm text-zinc-500 dark:border-zinc-800">No archive records match this filter.</p>
      ) : (
        <div className="mt-4 space-y-2">
          {records.map((record) => (
            <article key={record.message_id} className="flex flex-col gap-3 rounded-xl border border-zinc-100 p-3 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Message #{record.message_id}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${statusTone[record.status]}`}>{record.status}</span>
                  <span className="text-xs capitalize text-zinc-500">{record.channel_type} · {record.channel_id}</span>
                </div>
                <p className="mt-1 break-all text-xs text-zinc-500">
                  {record.storage_public_id || 'Cloudinary resource not recorded'} · {(record.file_size_bytes / 1024).toFixed(1)} KB · {record.attempt_count} attempt(s)
                </p>
                {record.last_error ? <p className="mt-1 break-words text-xs text-rose-700 dark:text-rose-300">{record.last_error}</p> : null}
              </div>
              <div className="shrink-0 text-xs text-zinc-500 sm:text-right">
                <p>Archived: {formatDate(record.archived_at)}</p>
                <p className="mt-1">Updated: {formatDate(record.updated_at)}</p>
                {record.next_retry_at ? <p className="mt-1">Next retry: {formatDate(record.next_retry_at)}</p> : null}
                {record.status === 'uploaded' ? (
                  <button
                    type="button"
                    className="mt-2 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-800 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-100"
                    onClick={() => void restoreMessage(record.message_id)}
                    disabled={restoringMessageId !== null}
                  >
                    {restoringMessageId === record.message_id ? 'Restoring…' : 'Restore message'}
                  </button>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      )}
      <p className="mt-3 text-[11px] text-zinc-500">Showing up to 100 recent records. Archive restore and scheduled retry controls are not available yet.</p>
    </section>
  );
}
