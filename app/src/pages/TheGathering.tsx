import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { MessageSquare, Send, ImagePlus, Mic, Lock, ShieldCheck, Flag, Plus, X, Users } from 'lucide-react';

type Attachment = {
  url: string;
  publicId: string;
  resourceType: 'image' | 'video' | 'raw';
  mimeType: string;
  bytes: number;
  format?: string;
  version?: number;
};
type Post = {
  id: string;
  parentPostId: string | null;
  body: string;
  attachments: Attachment[];
  authorAlias: string;
  createdAt: Date | string;
  status: string;
};

export default function TheGathering() {
  const navigate = useNavigate();
  const { user, isSuperAdmin } = useAuth();
  const utils = trpc.useUtils();
  const eligibility = trpc.gathering.eligibility.useQuery();
  const boxesQuery = trpc.gathering.boxes.useQuery(undefined, { enabled: eligibility.data?.eligible === true, refetchInterval: 30000 });
  const boxes = boxesQuery.data ?? [];
  const [boxId, setBoxId] = useState<string | null>(null);
  const activeBoxId = boxId ?? boxes[0]?.id ?? null;
  const activeBox = boxes.find((box) => box.id === activeBoxId);
  const boxIsOpen = activeBox?.status === 'active';
  const threadsQuery = trpc.gathering.threads.useQuery(
    { boxId: activeBoxId ?? '' },
    { enabled: Boolean(activeBoxId), refetchInterval: 10000 },
  );
  const threads = threadsQuery.data ?? [];
  const [threadId, setThreadId] = useState<string | null>(null);
  const [showNewThread, setShowNewThread] = useState(false);
  const activeThreadId = showNewThread ? null : threadId ?? threads[0]?.id ?? null;
  const postsQuery = trpc.gathering.posts.useQuery(
    { threadId: activeThreadId ?? '' },
    { enabled: Boolean(activeThreadId), refetchInterval: 5000 },
  );
  const posts = useMemo(() => (postsQuery.data ?? []) as Post[], [postsQuery.data]);

  const [newBoxTitle, setNewBoxTitle] = useState('');
  const [newBoxDescription, setNewBoxDescription] = useState('');
  const [showBoxForm, setShowBoxForm] = useState(false);
  const [threadTitle, setThreadTitle] = useState('');
  const [message, setMessage] = useState('');
  const [replyTo, setReplyTo] = useState<Post | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  const createBox = trpc.gathering.createBox.useMutation({
    onSuccess: async () => {
      setNewBoxTitle('');
      setNewBoxDescription('');
      setShowBoxForm(false);
      await utils.gathering.boxes.invalidate();
      toast.success('Suggestion box created.');
    },
    onError: (error) => toast.error(error.message),
  });
  const setBoxStatus = trpc.gathering.setBoxStatus.useMutation({ onSuccess: () => utils.gathering.boxes.invalidate(), onError: (error) => toast.error(error.message) });
  const createThread = trpc.gathering.createThread.useMutation({
    onSuccess: async (result) => {
      setThreadTitle('');
      setMessage('');
      setAttachments([]);
      setThreadId(result.id);
      setShowNewThread(false);
      await utils.gathering.threads.invalidate({ boxId: activeBoxId! });
      await utils.gathering.posts.invalidate({ threadId: result.id });
    },
    onError: (error) => toast.error(error.message),
  });
  const createPost = trpc.gathering.createPost.useMutation({
    onSuccess: async () => {
      setMessage('');
      setAttachments([]);
      setReplyTo(null);
      if (activeThreadId) await utils.gathering.posts.invalidate({ threadId: activeThreadId });
    },
    onError: (error) => toast.error(error.message),
  });
  const uploadSignature = trpc.gathering.uploadSignature.useMutation();
  const reportPost = trpc.gathering.reportPost.useMutation({
    onSuccess: () => toast.success('Report submitted for review.'),
    onError: (error) => toast.error(error.message),
  });
  const moderate = trpc.gathering.moderate.useMutation({
    onSuccess: async () => {
      if (activeThreadId) await utils.gathering.posts.invalidate({ threadId: activeThreadId });
      toast.success('Moderation action recorded.');
    },
    onError: (error) => toast.error(error.message),
  });

  const isPlatformAdmin = isSuperAdmin || user?.role === 'elevated_admin';
  const canManageBoxes = isPlatformAdmin || eligibility.data?.canManageBoxes === true;
  const canContribute = eligibility.data?.eligible === true && eligibility.data.identityProtectionConfigured === true;
  const replies = useMemo(() => posts.reduce<Record<string, Post[]>>((acc, post) => {
    if (post.parentPostId) (acc[post.parentPostId] ??= []).push(post);
    return acc;
  }, {}), [posts]);
  const topLevelPosts = posts.filter((post) => !post.parentPostId);

  useEffect(() => {
    if (activeThreadId) {
      const channel = supabase.channel(`gathering:${activeThreadId}`);
      channel.on('broadcast', { event: 'discussion_changed' }, () => {
        void utils.gathering.posts.invalidate({ threadId: activeThreadId });
      }).subscribe();
      return () => { void supabase.removeChannel(channel); };
    }
    return undefined;
  }, [activeThreadId, utils]);

  async function uploadFiles(files: FileList | File[]) {
    const selected = Array.from(files);
    if (!selected.length) return;
    setUploading(true);
    try {
      const uploaded: Attachment[] = [];
      for (const file of selected) {
        if (file.size > 25 * 1024 * 1024) throw new Error(`${file.name} exceeds the 25 MB limit.`);
        const resourceType: Attachment['resourceType'] = file.type.startsWith('image/')
          ? 'image'
          : file.type.startsWith('video/') || file.type.startsWith('audio/')
            ? 'video'
            : 'raw';
        const signed = await uploadSignature.mutateAsync({ resourceType });
        const form = new FormData();
        Object.entries(signed.fields).forEach(([key, value]) => form.append(key, String(value)));
        form.append('file', file);
        const response = await fetch(signed.uploadUrl, { method: 'POST', body: form });
        const result = await response.json();
        if (!response.ok || !result.secure_url || !result.public_id) {
          throw new Error(result.error?.message || 'Cloudinary upload failed.');
        }
        uploaded.push({
          url: result.secure_url,
          publicId: result.public_id,
          resourceType: result.resource_type,
          mimeType: file.type || 'application/octet-stream',
          bytes: result.bytes ?? file.size,
          format: result.format,
          version: result.version,
        });
      }
      setAttachments((current) => [...current, ...uploaded].slice(0, 5));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to upload attachment.');
    } finally {
      setUploading(false);
    }
  }

  async function startVoiceNote() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recordedChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) recordedChunksRef.current.push(event.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        const file = new File([blob], `voice-note-${Date.now()}.webm`, { type: blob.type });
        await uploadFiles([file]);
        setRecording(false);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      toast.error('Microphone access is unavailable. You can attach an audio recording instead.');
    }
  }

  function stopVoiceNote() {
    recorderRef.current?.stop();
  }

  function submitContribution() {
    if (!canContribute || !activeBoxId || !boxIsOpen) return;
    if (!activeThreadId) {
      if (!threadTitle.trim()) {
        toast.error('Enter a discussion title.');
        return;
      }
      createThread.mutate({ boxId: activeBoxId, title: threadTitle, body: message, attachments });
    } else {
      createPost.mutate({
        threadId: activeThreadId,
        parentPostId: replyTo?.id,
        body: message,
        attachments,
      });
    }
  }

  if (eligibility.isLoading) return <div className="py-16 text-center text-sm text-zinc-500">Checking community membership…</div>;
  if (!eligibility.data?.eligible) {
    return (
      <section className="mx-auto max-w-2xl rounded-3xl border border-amber-200 bg-amber-50 p-8 text-center dark:border-amber-900 dark:bg-amber-950/30">
        <Users className="mx-auto mb-4 h-10 w-10 text-amber-700 dark:text-amber-300" />
        <h1 className="text-2xl font-bold">The Gathering</h1>
        <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-300">Join at least one community before entering this shared discussion space.</p>
        <button onClick={() => navigate('/community')} className="mt-6 rounded-xl bg-amber-500 px-5 py-3 text-sm font-semibold text-zinc-950">Explore communities</button>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <header className="rounded-3xl border border-amber-100 bg-gradient-to-br from-amber-50 via-white to-orange-50 p-6 dark:border-zinc-800 dark:from-zinc-900 dark:via-zinc-900 dark:to-zinc-950">
        <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300"><MessageSquare className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-[0.18em]">Community arena</span></div>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">The Gathering</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-600 dark:text-zinc-300">Share suggestions, ask questions and build constructive conversations. Your account identity is not displayed to other participants.</p>
        <div className="mt-4 flex items-start gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-xs leading-5 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Contributions use a thread-specific anonymous name. Public discussion text is readable to eligible members; account-to-alias mapping is encrypted separately. Voice recordings can still identify a speaker.</span>
        </div>
      </header>

      {!eligibility.data.identityProtectionConfigured && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          <Lock className="mr-2 inline h-4 w-4" /> Anonymous posting is disabled until the server-only GATHERING_IDENTITY_ENCRYPTION_KEY is configured. Reading remains available.
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Suggestion boxes</h2>
            {canManageBoxes && <button onClick={() => setShowBoxForm((v) => !v)} className="rounded-lg border p-2 text-amber-700 dark:border-zinc-700 dark:text-amber-300"><Plus className="h-4 w-4" /></button>}
          </div>
          {showBoxForm && (
            <div className="space-y-2 rounded-2xl border p-3 dark:border-zinc-700">
              <input value={newBoxTitle} onChange={(e) => setNewBoxTitle(e.target.value)} placeholder="Suggestion box title" className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm dark:border-zinc-700" />
              <textarea value={newBoxDescription} onChange={(e) => setNewBoxDescription(e.target.value)} placeholder="Description" className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm dark:border-zinc-700" rows={3} />
              <button disabled={!newBoxTitle.trim() || createBox.isPending} onClick={() => createBox.mutate({ title: newBoxTitle, description: newBoxDescription })} className="w-full rounded-lg bg-amber-500 px-3 py-2 text-sm font-semibold text-zinc-950">Create box</button>
            </div>
          )}
          {boxes.map((box) => (
            <div key={box.id} className={`rounded-2xl border p-3 transition ${activeBoxId === box.id ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/30' : 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900'}`}>
              <button onClick={() => { setBoxId(box.id); setThreadId(null); setShowNewThread(false); }} className="w-full text-left">
                <span className="block text-sm font-semibold">{box.title}</span>
                {box.description && <span className="mt-1 block text-xs leading-5 text-zinc-500">{box.description}</span>}
                <span className="mt-1 block text-[10px] uppercase tracking-wide text-zinc-400">{box.status}</span>
              </button>
              {canManageBoxes && <div className="mt-2 flex gap-3">
                <button onClick={() => setBoxStatus.mutate({ boxId: box.id, status: box.status === 'active' ? 'closed' : 'active', reason: 'Updated by an authorized administrator.' })} className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">{box.status === 'active' ? 'Close' : 'Reopen'}</button>
                <button onClick={() => { setBoxStatus.mutate({ boxId: box.id, status: 'archived', reason: 'Archived by an authorized administrator.' }); if (activeBoxId === box.id) setBoxId(null); }} className="text-[10px] text-rose-600">Archive</button>
              </div>}
            </div>
          ))}        </aside>

        <section className="min-w-0 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Discussions</h2>
            {canManageBoxes && activeThreadId && <button onClick={() => {
              const selected = threads.find((item) => item.id === activeThreadId);
              moderate.mutate({ threadId: activeThreadId, action: selected?.status === 'locked' ? 'unlock_thread' : 'lock_thread', reason: 'Discussion state changed by an authorized moderator.' });
            }} className="rounded-lg border px-3 py-2 text-xs dark:border-zinc-700">{threads.find((item) => item.id === activeThreadId)?.status === 'locked' ? 'Unlock discussion' : 'Lock discussion'}</button>}
            {activeBoxId && <button onClick={() => { setThreadId(null); setShowNewThread(true); setThreadTitle(''); setMessage(''); setReplyTo(null); }} className="rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-zinc-950">New discussion</button>}
          </div>
          <div className="flex flex-wrap gap-2">
            {threads.map((thread) => (
              <button key={thread.id} onClick={() => { setThreadId(thread.id); setShowNewThread(false); }} className={`rounded-full border px-3 py-2 text-xs ${activeThreadId === thread.id ? 'border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200' : 'border-zinc-200 dark:border-zinc-700'}`}>{thread.title}</button>
            ))}
            {!threads.length && <p className="text-sm text-zinc-500">No discussions yet. Start the first one.</p>}
          </div>

          {activeThreadId && (
            <div className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="flex items-center gap-2 text-xs text-zinc-500"><Lock className="h-3.5 w-3.5" /> Contributors appear under thread-specific aliases only.</div>
              {topLevelPosts.map((post) => (
                <PostTree
                  key={post.id}
                  post={post}
                  replies={replies}
                  depth={0}
                  onReply={setReplyTo}
                  onReport={(item) => {
                    const reason = window.prompt('Why are you reporting this contribution?');
                    if (reason?.trim()) reportPost.mutate({ postId: item.id, reason });
                  }}
                  onHide={canManageBoxes ? (item) => moderate.mutate({ postId: item.id, action: 'hide', reason: 'Hidden by an authorized moderator.' }) : undefined}
                />
              ))}
              {!posts.length && <p className="py-8 text-center text-sm text-zinc-500">No contributions yet.</p>}
            </div>
          )}

          <div className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
            {!boxIsOpen && activeBoxId && <p className="rounded-lg bg-zinc-100 p-3 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">This suggestion box is closed. Existing discussions remain readable.</p>}
            {replyTo && <div className="flex items-center justify-between rounded-lg bg-amber-50 px-3 py-2 text-xs dark:bg-amber-950/30"><span>Replying to {replyTo.authorAlias}</span><button onClick={() => setReplyTo(null)}><X className="h-4 w-4" /></button></div>}
            {!activeThreadId && <input value={threadTitle} onChange={(e) => setThreadTitle(e.target.value)} placeholder="Give your discussion a title" className="w-full rounded-xl border bg-transparent px-3 py-3 text-sm dark:border-zinc-700" />}
            <textarea value={message} onChange={(e) => setMessage(e.target.value)} placeholder={activeThreadId ? 'Write an anonymous reply…' : 'Describe your suggestion or question…'} rows={4} className="w-full resize-y rounded-xl border bg-transparent px-3 py-3 text-sm dark:border-zinc-700" />
            {attachments.length > 0 && <div className="flex flex-wrap gap-2">{attachments.map((item) => <span key={item.publicId} className="inline-flex items-center gap-2 rounded-full bg-zinc-100 px-3 py-1 text-xs dark:bg-zinc-800">{item.mimeType}<button onClick={() => setAttachments((items) => items.filter((x) => x.publicId !== item.publicId))}><X className="h-3 w-3" /></button></span>)}</div>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <label aria-disabled={!canContribute} className={`rounded-lg border p-2 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300 ${canContribute ? "cursor-pointer" : "cursor-not-allowed opacity-40"}`} title={canContribute ? "Attach image, audio or video" : "Anonymous posting is currently unavailable"}><ImagePlus className="h-4 w-4" /><input type="file" accept="image/*,audio/*,video/*" multiple disabled={!canContribute} className="hidden" onChange={(e) => e.target.files && void uploadFiles(e.target.files)} /></label>
                <button disabled={!canContribute || uploading || recording} onClick={() => recording ? stopVoiceNote() : void startVoiceNote()} className={`rounded-lg border p-2 dark:border-zinc-700 ${recording ? 'text-rose-600' : 'text-zinc-600 dark:text-zinc-300'}`} title={recording ? 'Stop voice note' : 'Record voice note'}><Mic className="h-4 w-4" /></button>
                {uploading && <span className="text-xs text-zinc-500">Uploading…</span>}
                {recording && <span className="text-xs text-rose-600">Recording…</span>}
              </div>
              <button disabled={!canContribute || !boxIsOpen || uploading || createPost.isPending || createThread.isPending || (!message.trim() && attachments.length === 0)} onClick={submitContribution} className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 disabled:opacity-40"><Send className="h-4 w-4" />{activeThreadId ? 'Send anonymously' : 'Start discussion'}</button>
            </div>
            <p className="text-[11px] leading-5 text-zinc-500">Do not include your name or contact details in your post. A voice recording may reveal who you are. Contributions are retained; ordinary deletion is not available.</p>
          </div>
        </section>
      </div>
    </div>
  );
}

function PostTree({ post, replies, depth, onReply, onReport, onHide }: {
  post: Post;
  replies: Record<string, Post[]>;
  depth: number;
  onReply: (post: Post) => void;
  onReport: (post: Post) => void;
  onHide?: (post: Post) => void;
}) {
  return (
    <div className={depth > 0 ? 'ml-4 border-l-2 border-amber-200 pl-3 dark:border-amber-900' : 'space-y-2'}>
      <PostCard
        post={post}
        onReply={() => onReply(post)}
        onReport={() => onReport(post)}
        onHide={onHide ? () => onHide(post) : undefined}
      />
      {(replies[post.id] ?? []).map((reply) => (
        <PostTree key={reply.id} post={reply} replies={replies} depth={depth + 1} onReply={onReply} onReport={onReport} onHide={onHide} />
      ))}
    </div>
  );
}

function PostCard({ post, onReply, onReport, onHide }: { post: Post; onReply: () => void; onReport: () => void; onHide?: () => void }) {
  return (
    <article className="rounded-xl border border-zinc-100 p-3 dark:border-zinc-800">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">{post.authorAlias}</span>
        <span className="text-[10px] text-zinc-400">{new Date(post.createdAt).toLocaleString()}</span>
      </div>
      {post.body && <p className="mt-2 whitespace-pre-wrap text-sm leading-6">{post.body}</p>}
      {post.attachments?.map((attachment) => (
        <div key={attachment.publicId} className="mt-3">
          {attachment.resourceType === 'image' ? <img src={attachment.url} alt="Anonymous contribution attachment" loading="lazy" className="max-h-72 rounded-xl object-contain" /> : attachment.mimeType?.startsWith('audio/') ? <audio src={attachment.url} controls className="w-full" /> : attachment.resourceType === 'video' ? <video src={attachment.url} controls className="max-h-72 w-full rounded-xl" /> : <a href={attachment.url} target="_blank" rel="noreferrer" className="text-xs text-amber-700 underline">Open attachment</a>}
        </div>
      ))}
      <div className="mt-3 flex items-center gap-3">
        <button onClick={onReply} className="text-xs font-medium text-amber-700 dark:text-amber-300">Reply</button>
        <button onClick={onReport} className="inline-flex items-center gap-1 text-xs text-zinc-500"><Flag className="h-3 w-3" />Report</button>
        {onHide && <button onClick={onHide} className="text-xs text-rose-600">Hide</button>}
      </div>
    </article>
  );
}
