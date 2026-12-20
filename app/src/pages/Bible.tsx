import { useState } from 'react';
import { useNavigate } from 'react-router';
import { trpc } from '@/providers/trpc';
import { Search, BookOpen, ChevronRight } from 'lucide-react';

export default function Bible() {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'old' | 'new'>('all');
  const [bibleLanguage, setBibleLanguage] = useState<'en' | 'yo'>('en');
  const { data: books, isLoading } = trpc.bible.books.useQuery();

  const filteredBooks = books?.filter((book) => {
    const matchesTestament = activeTab === 'all' || book.testament === activeTab;
    const matchesSearch = !search ||
      book.name.toLowerCase().includes(search.toLowerCase()) ||
      book.shortName.toLowerCase().includes(search.toLowerCase());
    return matchesTestament && matchesSearch;
  });
  const oldCount = books?.filter((book) => book.testament === 'old').length ?? 39;
  const newCount = books?.filter((book) => book.testament === 'new').length ?? 27;

  return (
    <main className="mx-auto max-w-6xl space-y-5 pb-10">
      <header className="flex flex-col gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"><BookOpen className="h-5 w-5" /></div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50">Holy Bible</h1>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">Choose a book and continue reading.</p>
          </div>
        </div>
        <div className="inline-flex self-start rounded-xl border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-900">
          <button type="button" onClick={() => setBibleLanguage('en')} aria-pressed={bibleLanguage === 'en'} className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${bibleLanguage === 'en' ? 'bg-amber-500 text-slate-950 shadow-sm' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}>English</button>
          <button type="button" onClick={() => setBibleLanguage('yo')} aria-pressed={bibleLanguage === 'yo'} className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${bibleLanguage === 'yo' ? 'bg-amber-500 text-slate-950 shadow-sm' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}>Yorùbá</button>
        </div>
      </header>
      <section className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="relative block w-full sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find a Bible book…" aria-label="Search Bible books" className="w-full rounded-xl border border-zinc-200 bg-white py-3 pl-10 pr-4 text-sm text-zinc-900 outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-500/20 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100" />
        </label>
        <div className="flex flex-wrap gap-2">
          {([
            { id: 'all', label: `All books · ${books?.length ?? 66}` },
            { id: 'old', label: `Old Testament · ${oldCount}` },
            { id: 'new', label: `New Testament · ${newCount}` },
          ] as const).map((tab) => (
            <button key={tab.id} type="button" onClick={() => setActiveTab(tab.id)} aria-pressed={activeTab === tab.id} className={`rounded-full px-3.5 py-2 text-xs font-semibold transition ${activeTab === tab.id ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'border border-zinc-200 bg-white text-zinc-600 hover:border-amber-300 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300'}`}>{tab.label}</button>
          ))}
        </div>
      </section>
      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{Array.from({ length: 12 }).map((_, index) => <div key={index} className="h-20 animate-pulse rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900" />)}</div>
      ) : filteredBooks?.length ? (
        <section aria-label="Bible books" className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {filteredBooks.map((book) => (
            <button key={book.id} type="button" onClick={() => navigate(`/bible/${book.id}?language=${bibleLanguage}`)} className="group flex items-center gap-3 rounded-2xl border border-zinc-200 bg-white p-3.5 text-left transition hover:border-amber-400 hover:bg-amber-50/40 focus:outline-none focus:ring-2 focus:ring-amber-500/30 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-amber-600 dark:hover:bg-amber-950/20">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-xs font-bold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">{book.shortName}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">{book.name}</span>
                <span className="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">{book.chapters} chapters <span className="px-1">·</span> {book.testament === 'old' ? 'Old Testament' : 'New Testament'}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400 transition group-hover:translate-x-0.5 group-hover:text-amber-600" />
            </button>
          ))}
        </section>
      ) : (
        <div className="rounded-2xl border border-dashed border-zinc-300 px-6 py-12 text-center dark:border-zinc-700">
          <BookOpen className="mx-auto mb-2 h-8 w-8 text-zinc-300 dark:text-zinc-600" />
          <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">No books found</p>
          <p className="mt-1 text-xs text-zinc-500">Try another title or clear your search.</p>
          {search && <button type="button" onClick={() => setSearch('')} className="mt-3 text-xs font-semibold text-amber-700 dark:text-amber-300">Clear search</button>}
        </div>
      )}
    </main>
  );
}
