import { useState } from 'react';
import { trpc } from '@/providers/trpc';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import {
  Upload,
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  FileAudio,
  FileVideo,
  FileImage,
  ExternalLink,
  Loader2,
} from 'lucide-react';

interface MediaUploadProps {
  onUpload: (url: string) => void;
  accept?: string;
  label?: string;
}

type UploadStatus = 'idle' | 'uploading' | 'archiving' | 'done' | 'error';
type AssetFilter = 'audio' | 'video' | 'image';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Size unavailable';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60);
  return `${minutes}:${String(remainingSeconds).padStart(2, '0')}`;
}

export default function MediaUpload({
  onUpload,
  accept = 'image/*,video/*,audio/*',
  label = 'Upload Media',
}: MediaUploadProps) {
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState<UploadStatus>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [showBrowser, setShowBrowser] = useState(false);
  const [assetFilter, setAssetFilter] = useState<AssetFilter>('audio');
  const [nextCursor, setNextCursor] = useState<string | undefined>();

  const uploadUrlMutation = trpc.media.uploadUrl.useMutation();
  const archiveMutation = trpc.media.archiveToSupabase.useMutation();

  const assetQuery = trpc.media.listCloudinaryAssets.useQuery(
    {
      resourceType: assetFilter === 'image' ? 'image' : 'video',
      mediaKind: assetFilter === 'image' ? 'all' : assetFilter,
      maxResults: 50,
      nextCursor,
    },
    {
      enabled: showBrowser,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  );

  const changeAssetFilter = (filter: AssetFilter) => {
    setAssetFilter(filter);
    setNextCursor(undefined);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (!selected) return;

    setFile(selected);
    setStatus('uploading');
    setProgress(0);
    setErrorMsg('');

    try {
      // Step 1: Get signed upload URL from Cloudinary via tRPC
      const { uploadUrl, fields } = await uploadUrlMutation.mutateAsync({
        fileName: selected.name,
        mimeType: selected.type,
        folder: 'devotionals',
      });

      // Step 2: Build FormData
      const formData = new FormData();
      Object.entries(fields).forEach(([key, value]) => {
        formData.append(key, String(value));
      });
      formData.append('file', selected);

      // Step 3: Upload via XMLHttpRequest with progress tracking
      const secureUrl = await new Promise<string>((resolve, reject) => {
        const xhr = new XMLHttpRequest();

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            setProgress(Math.round((event.loaded / event.total) * 100));
          }
        };

        xhr.onload = () => {
          if (xhr.status === 200 || xhr.status === 201) {
            try {
              const response = JSON.parse(xhr.responseText) as { secure_url?: string };
              if (!response.secure_url) {
                reject(new Error('Cloudinary did not return a secure media URL.'));
                return;
              }
              resolve(response.secure_url);
            } catch {
              reject(new Error('Invalid response from Cloudinary.'));
            }
          } else {
            reject(new Error(`Upload failed with status ${xhr.status}`));
          }
        };

        xhr.onerror = () => reject(new Error('Network error during upload'));
        xhr.open('POST', uploadUrl);
        xhr.send(formData);
      });

      // Step 4: Archive the new asset to Supabase Storage
      setStatus('archiving');
      await archiveMutation.mutateAsync({
        cloudinaryUrl: secureUrl,
        fileName: selected.name,
      });

      // Step 5: Notify parent
      setStatus('done');
      setProgress(100);
      onUpload(secureUrl);
    } catch (err: unknown) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed. Please try again.');
    }
  };

  const statusLabel: Record<UploadStatus, string> = {
    idle: '',
    uploading: 'Uploading...',
    archiving: 'Archiving to storage...',
    done: 'Upload complete',
    error: '',
  };

  const selectedAssets = assetQuery.data?.assets ?? [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {/* Upload new file */}
        <label className="flex items-center gap-2 cursor-pointer w-fit">
          <span className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-sm font-semibold shadow-sm transition-colors">
            <Upload className="w-4 h-4" />
            {label}
          </span>
          <input
            type="file"
            accept={accept}
            onChange={handleFileChange}
            disabled={status === 'uploading' || status === 'archiving'}
            className="sr-only"
            aria-label={label}
          />
        </label>

        {/* Browse the Cloudinary library without downloading or re-uploading anything */}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setShowBrowser((open) => !open)}
        >
          <FolderOpen className="w-4 h-4 mr-2" />
          {showBrowser ? 'Hide Cloudinary library' : 'Browse existing media'}
        </Button>
      </div>

      {file && status !== 'idle' && (
        <span className="block text-xs text-zinc-500 max-w-[240px] truncate">{file.name}</span>
      )}

      {/* Upload progress */}
      {(status === 'uploading' || status === 'archiving') && (
        <div className="space-y-1">
          <Progress value={progress} className="h-2 w-full max-w-xs" />
          <p className="text-xs text-zinc-500">
            {statusLabel[status]} {status === 'uploading' ? `${progress}%` : ''}
          </p>
        </div>
      )}

      {status === 'done' && (
        <div className="flex items-center gap-1.5 text-xs text-emerald-600">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>Upload complete</span>
        </div>
      )}

      {status === 'error' && errorMsg && (
        <div className="flex items-center gap-1.5 text-xs text-red-500">
          <AlertCircle className="w-3.5 h-3.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {showBrowser && (
        <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#0c0c0f] p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Cloudinary media library</h3>
              <p className="text-xs text-zinc-500">Select an existing asset; it will not be uploaded again.</p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => void assetQuery.refetch()} disabled={assetQuery.isFetching}>
              {assetQuery.isFetching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Refresh'}
            </Button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(['audio', 'video', 'image'] as const).map((filter) => (
              <Button
                key={filter}
                type="button"
                size="sm"
                variant={assetFilter === filter ? 'default' : 'outline'}
                onClick={() => changeAssetFilter(filter)}
                className={assetFilter === filter ? 'bg-amber-500 text-slate-950 hover:bg-amber-600' : ''}
              >
                {filter === 'audio' ? 'Audio' : filter === 'video' ? 'Video' : 'Images'}
              </Button>
            ))}
          </div>

          {assetQuery.isLoading && (
            <div className="flex items-center gap-2 py-6 text-xs text-zinc-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              Connecting to Cloudinary...
            </div>
          )}

          {assetQuery.error && (
            <div className="rounded-lg bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 p-3 text-xs text-red-700 dark:text-red-300 space-y-2">
              <p>{assetQuery.error.message}</p>
              <a
                href="https://vercel.com/connect/cloudinary"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold underline"
              >
                Open Cloudinary connection in Vercel <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}

          {!assetQuery.isLoading && !assetQuery.error && selectedAssets.length === 0 && (
            <p className="py-6 text-center text-xs text-zinc-500">No assets were returned for this filter.</p>
          )}

          {selectedAssets.length > 0 && (
            <div className="space-y-2">
              {selectedAssets.map((asset) => {
                const Icon = asset.mediaKind === 'audio'
                  ? FileAudio
                  : asset.mediaKind === 'video'
                    ? FileVideo
                    : FileImage;
                const assetKey = asset.assetId ?? asset.publicId;
                return (
                  <div
                    key={assetKey}
                    className="flex items-center justify-between gap-3 rounded-lg border border-zinc-100 dark:border-zinc-800 p-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Icon className="w-5 h-5 shrink-0 text-amber-600" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-zinc-800 dark:text-zinc-100">{asset.displayName}</p>
                        <p className="text-[10px] text-zinc-500">
                          {asset.format.toUpperCase()} · {formatBytes(asset.sizeBytes)}
                          {asset.durationSeconds !== null ? ` · ${formatDuration(asset.durationSeconds)}` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {asset.secureUrl && (
                        <a href={asset.secureUrl} target="_blank" rel="noreferrer" className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="Open media in new tab">
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={!asset.secureUrl}
                        onClick={() => {
                          if (!asset.secureUrl) return;
                          onUpload(asset.secureUrl);
                          setShowBrowser(false);
                          setStatus('idle');
                          setFile(null);
                        }}
                      >
                        Use asset
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {assetQuery.data?.nextCursor && (
            <div className="flex justify-center border-t border-zinc-100 dark:border-zinc-800 pt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setNextCursor(assetQuery.data?.nextCursor ?? undefined)}
                disabled={assetQuery.isFetching}
              >
                Load next page
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
