import { useState, useEffect } from 'react';
import { trpc } from '@/providers/trpc';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';
import { format } from 'date-fns';
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from '@/components/ui/table';

type LogRow = {
  id: number;
  ipAddress: string | null;
  resourceId: string | null;
  userAgent: string | null;
  metadata: unknown;
  occurredAt: Date;
};

export default function AnonymousLogAdmin() {
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<LogRow[]>([]);

  type LogQueryResult = { items: LogRow[]; total: number } | undefined;
  const { data, isLoading, isFetching } = trpc.anonymousLog.list.useQuery(
    { limit: 50, offset },
    { placeholderData: (prev: LogQueryResult) => prev }
  );

  // Accumulate rows across pages
  useEffect(() => {
    if (!data?.items) return;
    if (offset === 0) {
      setRows(data.items as LogRow[]);
    } else {
      setRows((prev) => [...prev, ...(data.items as LogRow[])]);
    }
  }, [data, offset]);

  const total = data?.total ?? 0;
  const hasMore = rows.length < total;

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex items-center justify-between">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Anonymous visitor log — {total} total {total === 1 ? 'entry' : 'entries'}
        </p>
      </div>

      <div className="border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden bg-white dark:bg-[#0c0c0f]">
        {isLoading && rows.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
          </div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400 text-center py-10">
            No anonymous visits recorded.
          </p>
        ) : (
          <>
            <div className="divide-y divide-zinc-100 dark:divide-zinc-800 lg:hidden">
              {rows.map((row) => (
                <article key={row.id} className="min-w-0 space-y-2.5 p-4">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Visit time</span>
                    <time className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {format(new Date(row.occurredAt), 'MMM d, yyyy HH:mm')}
                    </time>
                  </div>
                  <div className="grid min-w-0 gap-1.5 text-sm">
                    <div className="grid min-w-0 grid-cols-[5.25rem_minmax(0,1fr)] gap-2">
                      <span className="text-xs text-zinc-500">Visitor ID</span>
                      <code className="min-w-0 break-all text-xs text-zinc-600 dark:text-zinc-400">
                        {row.ipAddress ? row.ipAddress.slice(0, 12) + '…' : '—'}
                      </code>
                    </div>
                    <div className="grid min-w-0 grid-cols-[5.25rem_minmax(0,1fr)] gap-2">
                      <span className="text-xs text-zinc-500">Page</span>
                      <span className="min-w-0 break-all text-zinc-700 dark:text-zinc-300">
                        {row.resourceId ?? '—'}
                      </span>
                    </div>
                    <div className="grid min-w-0 grid-cols-[5.25rem_minmax(0,1fr)] gap-2">
                      <span className="text-xs text-zinc-500">Browser</span>
                      <span className="min-w-0 break-words text-xs text-zinc-500 dark:text-zinc-400">
                        {row.userAgent
                          ? row.userAgent.length > 90
                            ? `${row.userAgent.slice(0, 90)}...`
                            : row.userAgent
                          : '—'}
                      </span>
                    </div>
                  </div>
                </article>
              ))}
            </div>
            <div className="hidden min-w-0 lg:block">
              <Table>
            <TableHeader>
              <TableRow className="border-zinc-200 dark:border-zinc-800">
                <TableHead className="text-xs text-zinc-500 dark:text-zinc-400 font-semibold">
                  Date / Time
                </TableHead>
                <TableHead className="text-xs text-zinc-500 dark:text-zinc-400 font-semibold">
                  Visitor ID (hashed)
                </TableHead>
                <TableHead className="text-xs text-zinc-500 dark:text-zinc-400 font-semibold">
                  Page
                </TableHead>
                <TableHead className="text-xs text-zinc-500 dark:text-zinc-400 font-semibold">
                  User Agent
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={row.id}
                  className="border-zinc-100 dark:border-zinc-800 text-sm"
                >
                  <TableCell className="whitespace-nowrap text-zinc-700 dark:text-zinc-300">
                    {format(new Date(row.occurredAt), 'MMM d, yyyy HH:mm')}
                  </TableCell>
                  <TableCell className="break-all font-mono text-xs text-zinc-600 dark:text-zinc-400">
                    {row.ipAddress ? row.ipAddress.slice(0, 12) + '…' : '—'}
                  </TableCell>
                  <TableCell className="max-w-[200px] break-all text-zinc-700 dark:text-zinc-300">
                    {row.resourceId ?? '—'}
                  </TableCell>
                  <TableCell className="max-w-[260px] break-words text-xs text-zinc-500 dark:text-zinc-400">
                    {row.userAgent
                      ? row.userAgent.length > 60
                        ? `${row.userAgent.slice(0, 60)}...`
                        : row.userAgent
                      : '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
              </Table>
            </div>
          </>
        )}
      </div>

      {hasMore && (
        <div className="flex justify-center pt-2">
          <Button
            onClick={() => setOffset((prev) => prev + 50)}
            disabled={isFetching}
            className="bg-amber-500 hover:bg-amber-600 text-slate-950"
          >
            {isFetching ? (
              <><Loader2 className="w-4 h-4 animate-spin mr-2" /> Loading...</>
            ) : (
              'Load more'
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
