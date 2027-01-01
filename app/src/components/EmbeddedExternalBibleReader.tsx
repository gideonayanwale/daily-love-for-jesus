import { useEffect, useState } from "react";
import { ExternalLink, X } from "lucide-react";

type EmbeddedBibleRequest = {
  title: string;
  url: string;
};

export default function EmbeddedExternalBibleReader() {
  const [reader, setReader] = useState<EmbeddedBibleRequest | null>(null);

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const detail = (event as CustomEvent<EmbeddedBibleRequest>).detail;
      if (!detail || typeof detail.title !== "string" || typeof detail.url !== "string") return;

      try {
        const url = new URL(detail.url);
        // Only allow the trusted Bible.com publisher host from the translation catalog.
        if (url.protocol !== "https:" || !["bible.com", "www.bible.com"].includes(url.hostname)) return;
        setReader({ title: detail.title, url: url.toString() });
      } catch {
        // Ignore malformed provider URLs.
      }
    };

    window.addEventListener("dlfj:open-external-bible", handleOpen);
    return () => window.removeEventListener("dlfj:open-external-bible", handleOpen);
  }, []);

  if (!reader) return null;

  return (
    <section
      aria-label={reader.title}
      className="fixed inset-x-0 top-16 bottom-[76px] md:bottom-0 z-30 flex flex-col bg-white dark:bg-[#09090b] border-y border-zinc-200 dark:border-zinc-800 shadow-2xl"
    >
      <div className="h-12 shrink-0 px-4 flex items-center justify-between gap-3 bg-white dark:bg-[#0c0c0f] border-b border-zinc-200 dark:border-zinc-800">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-zinc-900 dark:text-zinc-100 truncate">{reader.title}</h2>
          <p className="text-[10px] text-zinc-500">Publisher-hosted reader · inside Daily Love for Jesus</p>
        </div>
        <button
          type="button"
          onClick={() => setReader(null)}
          aria-label="Close embedded Bible reader"
          className="w-9 h-9 shrink-0 rounded-lg border border-zinc-200 dark:border-zinc-700 flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <iframe
        key={reader.url}
        src={reader.url}
        title={reader.title}
        className="w-full flex-1 min-h-[120px] border-0 bg-white"
        loading="lazy"
        referrerPolicy="strict-origin-when-cross-origin"
        allow="autoplay; clipboard-write; fullscreen; web-share"
      />
      <div className="relative z-10 shrink-0 px-3 py-2 bg-zinc-50 dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3">
        <p className="text-[10px] text-zinc-500">If the publisher blocks embedded viewing, the reader may not load here.</p>
        <a href={reader.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 dark:text-sky-400 whitespace-nowrap">
          Open publisher <ExternalLink className="w-3 h-3" />
        </a>
      </div>
    </section>
  );
}
