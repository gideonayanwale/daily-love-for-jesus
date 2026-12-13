import { useParams, useNavigate, useSearchParams } from 'react-router';
import { useEffect } from 'react';
import { trpc } from '@/providers/trpc';
import { ArrowLeft, BookOpen } from 'lucide-react';

export default function BibleChapter() {
  const { bookNumber } = useParams<{ bookNumber: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const readerQuery = searchParams.toString();
  const bNum = Number(bookNumber ?? '1');
  const isValidBookId = Number.isSafeInteger(bNum) && bNum >= 1 && bNum <= 66;

  const { data: book, isLoading: isBookLoading, isError: bookError, refetch: refetchBook } = trpc.bible.bookById.useQuery({
    id: bNum,
  }, {
    enabled: isValidBookId,
  });

  const { data: chapters, isLoading: isChaptersLoading, isError: chaptersError, refetch: refetchChapters } = trpc.bible.chapters.useQuery({
    bookNumber: book?.bookNumber ?? bNum,
  }, {
    enabled: isValidBookId && book !== undefined,
  });

  const isLoading = isBookLoading || isChaptersLoading;

  useEffect(() => {
    if (!isValidBookId) navigate('/bible', { replace: true });
  }, [isValidBookId, navigate]);

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* ── Top Header ──────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
        <button
          onClick={() => navigate('/bible')}
          className="w-9 h-9 flex items-center justify-center rounded-xl border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-900 text-zinc-700 dark:text-zinc-300 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-extrabold text-zinc-950 dark:text-zinc-50">
              {book?.name ?? 'Loading...'}
            </h1>
            {book && (
              <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-400 text-xs font-bold uppercase">
                {book.shortName}
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-400 dark:text-zinc-500 mt-0.5">
            {book?.testament === 'old' ? 'Old Testament' : 'New Testament'} &bull;{' '}
            {book?.genre || 'Scripture'} &bull; {book?.chapters} {book?.chapters === 1 ? 'Chapter' : 'Chapters'}
          </p>
        </div>
      </div>

      {/* ── Chapters Grid ───────────────────────────────────────────────────── */}
      <div className="bg-white dark:bg-[#0c0c0f] border border-zinc-200 dark:border-zinc-800 rounded-3xl p-6 sm:p-8 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Select a Chapter to Read
          </p>
          <span className="text-xs text-zinc-400">
            {chapters?.length ?? 0} chapters
          </span>
        </div>

        {isLoading ? (
          <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-2.5">
            {Array.from({ length: 20 }).map((_, i) => (
              <div
                key={i}
                className="aspect-square rounded-xl bg-zinc-100 dark:bg-zinc-800/60 animate-pulse"
              />
            ))}
          </div>
        ) : bookError || chaptersError ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-6 text-center dark:border-amber-900/60 dark:bg-amber-950/20">
            <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Chapters could not be loaded</h3>
            <p className="mt-2 text-xs leading-5 text-zinc-600 dark:text-zinc-400">
              The Bible catalogue is temporarily unavailable. We will not show placeholder chapters that could lead to broken pages.
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <button onClick={() => { void refetchBook(); void refetchChapters(); }} className="rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-600">Retry</button>
              <button onClick={() => navigate('/bible')} className="rounded-lg border border-zinc-300 px-4 py-2 text-xs font-semibold text-zinc-700 dark:border-zinc-700 dark:text-zinc-200">Back to Bible</button>
            </div>
          </div>
        ) : !book ? (
          <div className="py-10 text-center text-xs text-zinc-500">This Bible book could not be found. <button onClick={() => navigate('/bible')} className="font-semibold text-amber-700 underline">Return to the Bible</button></div>
        ) : chapters && chapters.length > 0 ? (
          <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-2.5">
            {chapters.map((chapter) => (
              <button
                key={chapter}
                onClick={() => navigate(`/bible/${bNum}/${chapter}${readerQuery ? `?${readerQuery}` : ''}`)}
                className="aspect-square bg-zinc-50 dark:bg-zinc-900/60 rounded-xl border border-zinc-200 dark:border-zinc-800 flex items-center justify-center font-bold text-zinc-800 dark:text-zinc-200 text-sm hover:bg-amber-500 hover:border-amber-400 hover:text-slate-950 dark:hover:text-slate-950 transition-all shadow-xs active:scale-95"
              >
                {chapter}
              </button>
            ))}
          </div>
        ) : (
          <div className="py-10 text-center text-xs text-zinc-500">No chapters are currently listed for this book.</div>
        )}
      </div>
    </div>
  );
}
