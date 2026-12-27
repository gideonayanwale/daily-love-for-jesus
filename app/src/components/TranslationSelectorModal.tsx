import { useState, useEffect } from "react";
import { trpc } from "@/providers/trpc";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Search, Globe, Check, Download, Trash2, Loader2, ExternalLink, ArrowLeft } from "lucide-react";
import {
  getDownloadedTranslations,
  deleteDownloadedTranslation,
} from "@/lib/bibleOffline";

interface TranslationSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentTranslation: string;
  onSelectTranslation: (translation: string) => void;
  onStartDownload?: (translation: string) => void;
}

export function TranslationSelectorModal({
  isOpen,
  onClose,
  currentTranslation,
  onSelectTranslation,
  onStartDownload,
}: TranslationSelectorModalProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"popular" | "en" | "yo" | "es" | "fr" | "all">("popular");
  const [downloadedSet, setDownloadedSet] = useState<Set<string>>(new Set());
  const [embeddedTranslation, setEmbeddedTranslation] = useState<{ title: string; url: string } | null>(null);

  const { data: allTranslations, isLoading } = trpc.bible.translations.useQuery(undefined, {
    enabled: isOpen,
    staleTime: 1000 * 60 * 60,
  });

  const { data: popularList } = trpc.bible.popularTranslations.useQuery(undefined, {
    enabled: isOpen,
  });

  const refreshDownloaded = async () => {
    const list = await getDownloadedTranslations();
    setDownloadedSet(new Set(list.map((t) => t.toUpperCase())));
  };

  useEffect(() => {
    if (isOpen) {
      refreshDownloaded();
      setEmbeddedTranslation(null);
    }
  }, [isOpen]);

  const listToFilter = allTranslations ?? popularList ?? [];

  const filtered = listToFilter.filter((t) => {
    const matchesSearch =
      t.shortName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      t.fullName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      t.language.toLowerCase().includes(searchQuery.toLowerCase());

    if (!matchesSearch) return false;
    if (searchQuery.trim().length > 0) return true;
    if (activeTab === "popular") return !!t.isPopular;
    if (activeTab === "en") return t.language.toLowerCase().includes("english");
    if (activeTab === "yo") return t.language.toLowerCase().includes("yor");
    if (activeTab === "es") return t.language.toLowerCase().includes("spanish") || t.language.toLowerCase().includes("español");
    if (activeTab === "fr") return t.language.toLowerCase().includes("french") || t.language.toLowerCase().includes("français");
    return true;
  });

  const handleDeleteOffline = async (e: React.MouseEvent, shortName: string) => {
    e.stopPropagation();
    await deleteDownloadedTranslation(shortName);
    await refreshDownloaded();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={`w-[96vw] max-w-5xl max-h-[90vh] flex flex-col p-0 gap-0 rounded-2xl overflow-hidden bg-white/95 backdrop-blur-xl border border-gray-100 shadow-2xl ${embeddedTranslation ? "h-[88vh]" : ""}`}>
        <DialogHeader className="p-4 pb-3 border-b border-gray-100">
          <div className="flex items-center gap-2">
            {embeddedTranslation && (
              <button
                type="button"
                onClick={() => setEmbeddedTranslation(null)}
                className="w-9 h-9 shrink-0 rounded-xl border border-gray-200 flex items-center justify-center text-gray-600 hover:bg-gray-100"
                aria-label="Back to Bible translations"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="w-8 h-8 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center">
              <Globe className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-base font-bold text-gray-800">
                {embeddedTranslation ? embeddedTranslation.title : "Select Bible Translation"}
              </DialogTitle>
              <DialogDescription className="text-xs text-gray-500">
                {embeddedTranslation
                  ? "Reading inside Daily Love for Jesus. Your app navigation remains available."
                  : "Multi-version & multilingual Bible support"}
              </DialogDescription>
            </div>
          </div>

          {!embeddedTranslation && (
            <>
              <div className="relative mt-3">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search version (e.g. ESV, Reina-Valera, Segond)..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 focus:bg-white transition-all"
                />
              </div>

              {searchQuery.trim().length === 0 && (
                <div className="flex items-center gap-1.5 mt-2.5 overflow-x-auto pb-1 scrollbar-none">
                  {(
                    [
                      { id: "popular", label: "Popular" },
                      { id: "en", label: "English" },
                      { id: "yo", label: "Yorùbá" },
                      { id: "es", label: "Español" },
                      { id: "fr", label: "Français" },
                      { id: "all", label: "All Languages" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                        activeTab === tab.id
                          ? "bg-amber-500 text-white shadow-sm"
                          : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </DialogHeader>

        {embeddedTranslation ? (
          <div className="flex-1 min-h-0 bg-white">
            <iframe
              key={embeddedTranslation.url}
              src={embeddedTranslation.url}
              title={`${embeddedTranslation.title} Bible reader`}
              className="w-full h-full border-0 bg-white"
              loading="lazy"
              referrerPolicy="strict-origin-when-cross-origin"
              allow="autoplay; clipboard-write; fullscreen; web-share"
            />
            <div className="px-3 py-2 border-t border-gray-100 bg-gray-50 flex items-center justify-between gap-3">
              <p className="text-[11px] text-gray-500">
                If the publisher prevents embedded viewing, use its reader directly.
              </p>
              <a
                href={embeddedTranslation.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 whitespace-nowrap"
              >
                Open provider <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto p-3 space-y-1.5 max-h-[60vh]">
              {isLoading ? (
                <div className="flex flex-col items-center justify-center py-12 gap-2 text-gray-400">
                  <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
                  <p className="text-xs">Loading Bible translations...</p>
                </div>
              ) : filtered.length === 0 ? (
                <div className="text-center py-10 text-gray-400 text-xs">
                  No translations found matching "{searchQuery}"
                </div>
              ) : (
                filtered.map((item) => {
                  const itemCode = item.code ?? item.shortName;
                  const deliveryMode = item.deliveryMode ?? (["KJV", "OYCB"].includes(itemCode.toUpperCase()) ? "local" : "provider");
                  const isExternal = deliveryMode === "external" && Boolean(item.externalUrl);
                  const isYoruba = item.language.toLowerCase().includes("yor");
                  const isProvider = deliveryMode === "provider";
                  const isSelected = itemCode.toUpperCase() === currentTranslation.toUpperCase();
                  const isDownloaded = downloadedSet.has(itemCode.toUpperCase());

                  return (
                    <div
                      key={`${item.language}-${item.shortName}`}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          if (isExternal && item.externalUrl && isYoruba) {
                            setEmbeddedTranslation({ title: item.fullName, url: item.externalUrl });
                          } else if (isExternal && item.externalUrl) {
                            window.open(item.externalUrl, "_blank", "noopener,noreferrer");
                          } else {
                            onSelectTranslation(itemCode);
                            onClose();
                          }
                        }
                      }}
                      onClick={() => {
                        if (isExternal && item.externalUrl && isYoruba) {
                          setEmbeddedTranslation({ title: item.fullName, url: item.externalUrl });
                          return;
                        }
                        if (isExternal && item.externalUrl) {
                          window.open(item.externalUrl, "_blank", "noopener,noreferrer");
                          return;
                        }
                        onSelectTranslation(itemCode);
                        onClose();
                      }}
                      className={`flex items-center justify-between p-2.5 rounded-xl border cursor-pointer transition-all ${
                        isSelected
                          ? "bg-amber-50/80 border-amber-300 ring-1 ring-amber-400"
                          : "bg-white hover:bg-gray-50/80 border-gray-100 hover:border-gray-200"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 pr-2">
                        <div className={`w-11 h-9 rounded-lg flex items-center justify-center font-bold text-xs flex-shrink-0 ${
                          isSelected ? "bg-amber-500 text-white shadow-sm" : "bg-gray-100 text-gray-700 font-semibold"
                        }`}>
                          {item.shortName}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <h4 className="font-semibold text-xs text-gray-800 truncate">{item.fullName}</h4>
                            {isDownloaded && (
                              <span className="px-1.5 py-0.2 text-[9px] font-bold bg-emerald-100 text-emerald-700 rounded-md">Offline</span>
                            )}
                            {isExternal && (
                              <span className="px-1.5 py-0.2 text-[9px] font-semibold bg-sky-50 text-sky-700 rounded-md">
                                {isYoruba ? "In-app reader" : "Online reader"}
                              </span>
                            )}
                            {isProvider && (
                              <span className="px-1.5 py-0.2 text-[9px] font-semibold bg-violet-50 text-violet-700 rounded-md">Provider</span>
                            )}
                          </div>
                          <p className="text-[10px] text-gray-400 truncate">{item.language}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {isExternal ? (
                          isYoruba ? <Globe className="w-4 h-4 text-sky-600" /> : <ExternalLink className="w-4 h-4 text-sky-600" />
                        ) : isDownloaded ? (
                          <button
                            type="button"
                            title="Delete downloaded offline copy"
                            onClick={(e) => handleDeleteOffline(e, itemCode)}
                            className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-50 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          onStartDownload && deliveryMode === "local" && (
                            <button
                              type="button"
                              title="Download for offline reading"
                              onClick={(e) => {
                                e.stopPropagation();
                                onStartDownload(itemCode);
                              }}
                              className="p-1.5 rounded-lg text-gray-400 hover:text-amber-600 hover:bg-amber-50 transition-colors"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                        {isSelected && (
                          <div className="w-6 h-6 rounded-full bg-amber-500 text-white flex items-center justify-center">
                            <Check className="w-3.5 h-3.5" />
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            <div className="p-3 bg-gray-50 border-t border-gray-100 text-center">
              <p className="text-[11px] text-gray-500">
                Downloaded translations work anywhere without internet connection.
              </p>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
