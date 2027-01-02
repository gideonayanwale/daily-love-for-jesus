import { useCallback, useEffect, useState } from 'react';
import { BookMarked, CalendarDays, Check, Loader2, NotebookPen, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useDatabaseRealtimeRefresh } from '@/hooks/useDatabaseRealtimeRefresh';

type Plan = { id: string; title: string; description: string | null; start_date: string | null; target_date: string | null; status: string; };
type Note = { id: string; title: string; content: string; scripture_reference: string | null; tags: string[]; is_pinned: boolean; };
type Jotting = { id: string; content: string; created_at: string; };

type Tab = 'plans' | 'notes' | 'jottings';

const inputClass = 'bg-white dark:bg-zinc-950';
const panelClass = 'rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 sm:p-5';

export default function PersonalStudySpace() {
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>('plans');
  const [plans, setPlans] = useState<Plan[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [jottings, setJottings] = useState<Jotting[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [planTitle, setPlanTitle] = useState('');
  const [planDescription, setPlanDescription] = useState('');
  const [planStart, setPlanStart] = useState('');
  const [planTarget, setPlanTarget] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [scripture, setScripture] = useState('');
  const [jotting, setJotting] = useState('');
  const [editingNote, setEditingNote] = useState<string | null>(null);

  const userId = user?.id;

  const load = useCallback(async () => {
    if (!userId) return;
    const [planResult, noteResult, jotResult] = await Promise.all([
      supabase.from('personal_study_plans').select('id,title,description,start_date,target_date,status').eq('user_id', userId).order('updated_at', { ascending: false }),
      supabase.from('personal_study_notes').select('id,title,content,scripture_reference,tags,is_pinned').eq('user_id', userId).order('updated_at', { ascending: false }),
      supabase.from('personal_study_jottings').select('id,content,created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(30),
    ]);
    const error = planResult.error || noteResult.error || jotResult.error;
    if (error) toast.error(error.message);
    setPlans((planResult.data ?? []) as Plan[]);
    setNotes((noteResult.data ?? []) as Note[]);
    setJottings((jotResult.data ?? []) as Jotting[]);
    setLoading(false);
  }, [userId]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- load() updates state only after its asynchronous Supabase requests settle.
  useEffect(() => { void load(); }, [load]);

  useDatabaseRealtimeRefresh(load);

  async function createPlan() {
    if (!user?.id || !planTitle.trim()) return;
    setSaving(true);
    const { error } = await supabase.from('personal_study_plans').insert({
      user_id: user.id, title: planTitle.trim(), description: planDescription.trim() || null,
      start_date: planStart || null, target_date: planTarget || null,
    });
    setSaving(false);
    if (error) return toast.error(error.message);
    setPlanTitle(''); setPlanDescription(''); setPlanStart(''); setPlanTarget('');
    toast.success('Study plan saved'); void load();
  }

  async function saveNote() {
    if (!user?.id || !noteTitle.trim() || !noteContent.trim()) return;
    setSaving(true);
    const payload = { title: noteTitle.trim(), content: noteContent.trim(), scripture_reference: scripture.trim() || null, updated_at: new Date().toISOString() };
    const result = editingNote
      ? await supabase.from('personal_study_notes').update(payload).eq('id', editingNote).eq('user_id', userId)
      : await supabase.from('personal_study_notes').insert({ ...payload, user_id: user.id });
    setSaving(false);
    if (result.error) return toast.error(result.error.message);
    setNoteTitle(''); setNoteContent(''); setScripture(''); setEditingNote(null);
    toast.success(editingNote ? 'Note updated' : 'Note saved'); void load();
  }

  async function saveJotting() {
    if (!user?.id || !jotting.trim()) return;
    setSaving(true);
    const { error } = await supabase.from('personal_study_jottings').insert({ user_id: user.id, content: jotting.trim() });
    setSaving(false);
    if (error) return toast.error(error.message);
    setJotting(''); toast.success('Jotting saved'); void load();
  }

  async function deleteRow(table: 'personal_study_plans' | 'personal_study_notes' | 'personal_study_jottings', id: string) {
    const result = table === 'personal_study_plans'
      ? await supabase.from('personal_study_plans').delete().eq('id', id).eq('user_id', user?.id ?? '')
      : table === 'personal_study_notes'
        ? await supabase.from('personal_study_notes').delete().eq('id', id).eq('user_id', user?.id ?? '')
        : await supabase.from('personal_study_jottings').delete().eq('id', id).eq('user_id', user?.id ?? '');
    if (result.error) return toast.error(result.error.message);
    if (editingNote === id) { setEditingNote(null); setNoteTitle(''); setNoteContent(''); setScripture(''); }
    void load();
  }

  async function togglePlan(plan: Plan) {
    const nextStatus = plan.status === 'completed' ? 'active' : 'completed';
    const { error } = await supabase.from('personal_study_plans').update({ status: nextStatus, updated_at: new Date().toISOString() }).eq('id', plan.id).eq('user_id', userId);
    if (error) return toast.error(error.message);
    void load();
  }

  function editNote(note: Note) {
    setTab('notes'); setEditingNote(note.id); setNoteTitle(note.title);
    setNoteContent(note.content); setScripture(note.scripture_reference ?? '');
  }

  return (
    <main className="mx-auto w-full max-w-5xl space-y-5 px-1 py-3 sm:px-0 sm:py-5">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">Your private workspace</p>
        <h1 className="text-2xl font-bold tracking-tight text-zinc-950 dark:text-white sm:text-3xl">My Study Space</h1>
        <p className="max-w-2xl text-sm leading-6 text-zinc-600 dark:text-zinc-400">Keep personal Bible study plans, scripture notes and quick spiritual reflections together. Only your account can access these entries.</p>
      </header>

      <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="Study space sections">
        {([
          ['plans', 'Study plans', CalendarDays],
          ['notes', 'Notes', BookMarked],
          ['jottings', 'Jottings', NotebookPen],
        ] as const).map(([key, label, Icon]) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`flex min-h-12 items-center justify-center gap-2 rounded-xl border px-2 py-3 text-xs font-semibold transition-colors sm:text-sm ${tab === key ? 'border-amber-500 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200' : 'border-zinc-200 bg-white text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400'}`}>
            <Icon className="h-4 w-4" /><span>{label}</span>
          </button>
        ))}
      </div>

      {loading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-amber-500" /></div> : (
        <>
          {tab === 'plans' && <section className="space-y-4">
            <div className={panelClass}>
              <h2 className="font-semibold text-zinc-950 dark:text-white">Create a study plan</h2>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Input className={inputClass} placeholder="Plan title (e.g. The Gospel of John)" value={planTitle} onChange={e => setPlanTitle(e.target.value)} maxLength={180} />
                <div className="grid grid-cols-2 gap-2"><Input className={inputClass} type="date" aria-label="Start date" value={planStart} onChange={e => setPlanStart(e.target.value)} /><Input className={inputClass} type="date" aria-label="Target date" value={planTarget} onChange={e => setPlanTarget(e.target.value)} /></div>
              </div>
              <Textarea className={`mt-3 ${inputClass}`} placeholder="Purpose, topics, objectives or weekly schedule…" value={planDescription} onChange={e => setPlanDescription(e.target.value)} rows={3} />
              <Button className="mt-3 w-full sm:w-auto" onClick={() => void createPlan()} disabled={saving || !planTitle.trim()}><Plus className="mr-2 h-4 w-4" />Save study plan</Button>
            </div>
            <div className="space-y-3">
              {plans.length === 0 ? <p className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700">Your study plans will appear here.</p> : plans.map(plan => (
                <article key={plan.id} className={panelClass}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0"><h3 className="font-semibold text-zinc-900 dark:text-white">{plan.title}</h3><p className="mt-1 whitespace-pre-wrap text-sm text-zinc-600 dark:text-zinc-400">{plan.description}</p><p className="mt-2 text-xs text-zinc-500">{plan.start_date || 'No start date'} · Target {plan.target_date || 'not set'}</p></div>
                    <div className="flex shrink-0 gap-1"><Button size="icon" variant="ghost" aria-label={plan.status === 'completed' ? 'Reopen plan' : 'Complete plan'} onClick={() => void togglePlan(plan)}><Check className={`h-4 w-4 ${plan.status === 'completed' ? 'text-emerald-600' : ''}`} /></Button><Button size="icon" variant="ghost" aria-label="Delete study plan" onClick={() => void deleteRow('personal_study_plans', plan.id)}><Trash2 className="h-4 w-4" /></Button></div>
                  </div>
                  {plan.status === 'completed' && <p className="mt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">Completed</p>}
                </article>
              ))}
            </div>
          </section>}

          {tab === 'notes' && <section className="space-y-4">
            <div className={panelClass}>
              <h2 className="font-semibold text-zinc-950 dark:text-white">{editingNote ? 'Edit study note' : 'Write a scripture note'}</h2>
              <Input className={`mt-3 ${inputClass}`} placeholder="Note title" value={noteTitle} onChange={e => setNoteTitle(e.target.value)} maxLength={180} />
              <Input className={`mt-3 ${inputClass}`} placeholder="Scripture reference (e.g. Luke 1:46–56)" value={scripture} onChange={e => setScripture(e.target.value)} maxLength={255} />
              <Textarea className={`mt-3 min-h-36 ${inputClass}`} placeholder="What did you observe? What is God teaching you? Add cross-references and application…" value={noteContent} onChange={e => setNoteContent(e.target.value)} rows={6} />
              <div className="mt-3 flex flex-wrap gap-2"><Button onClick={() => void saveNote()} disabled={saving || !noteTitle.trim() || !noteContent.trim()}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}{editingNote ? 'Update note' : 'Save note'}</Button>{editingNote && <Button variant="outline" onClick={() => { setEditingNote(null); setNoteTitle(''); setNoteContent(''); setScripture(''); }}>Cancel</Button>}</div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {notes.length === 0 ? <p className="col-span-full rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700">Your scripture notes will appear here.</p> : notes.map(note => (
                <article key={note.id} className={panelClass}><div className="flex items-start justify-between gap-2"><div className="min-w-0"><h3 className="font-semibold text-zinc-900 dark:text-white">{note.title}</h3>{note.scripture_reference && <p className="mt-1 text-xs font-semibold text-amber-700 dark:text-amber-400">{note.scripture_reference}</p>}</div><div className="flex shrink-0 gap-1"><Button size="icon" variant="ghost" aria-label="Edit note" onClick={() => editNote(note)}><NotebookPen className="h-4 w-4" /></Button><Button size="icon" variant="ghost" aria-label="Delete note" onClick={() => void deleteRow('personal_study_notes', note.id)}><Trash2 className="h-4 w-4" /></Button></div></div><p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-zinc-600 dark:text-zinc-400">{note.content}</p></article>
              ))}
            </div>
          </section>}

          {tab === 'jottings' && <section className="space-y-4">
            <div className={panelClass}><h2 className="font-semibold text-zinc-950 dark:text-white">Quick jotting</h2><Textarea className={`mt-3 min-h-28 ${inputClass}`} placeholder="Capture a thought, prayer point, question or insight…" value={jotting} onChange={e => setJotting(e.target.value)} rows={4} /><Button className="mt-3 w-full sm:w-auto" onClick={() => void saveJotting()} disabled={saving || !jotting.trim()}><Plus className="mr-2 h-4 w-4" />Save jotting</Button></div>
            <div className="space-y-3">{jottings.length === 0 ? <p className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700">Your quick jottings will appear here.</p> : jottings.map(item => <article key={item.id} className={panelClass}><div className="flex items-start justify-between gap-3"><p className="whitespace-pre-wrap text-sm leading-6 text-zinc-700 dark:text-zinc-300">{item.content}</p><Button size="icon" variant="ghost" aria-label="Delete jotting" onClick={() => void deleteRow('personal_study_jottings', item.id)}><Trash2 className="h-4 w-4" /></Button></div><time className="mt-2 block text-xs text-zinc-500">{new Date(item.created_at).toLocaleString()}</time></article>)}</div>
          </section>}
        </>
      )}
    </main>
  );
}
