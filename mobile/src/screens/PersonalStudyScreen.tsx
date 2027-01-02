import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NavBar } from '../components/NavBar';
import {
  createPersonalStudyJotting,
  createPersonalStudyPlan,
  deletePersonalStudyRecord,
  getCachedPersonalStudySpace,
  PersonalStudyJotting,
  PersonalStudyNote,
  PersonalStudyPlan,
  PersonalStudySnapshot,
  refreshPersonalStudySpace,
  savePersonalStudyNote,
  setPersonalStudyPlanStatus,
} from '../lib/personalStudyStorage';
import { getMobileSessionContext } from '../lib/supabase';

type StudyTab = 'plans' | 'notes' | 'jottings';

const initialSnapshot: PersonalStudySnapshot = {
  plans: [],
  notes: [],
  jottings: [],
  pendingSyncCount: 0,
  offline: true,
};

function ActionButton({
  title,
  onPress,
  disabled = false,
  subtle = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  subtle?: boolean;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      className={'min-h-11 rounded-xl px-4 py-3 ' + (subtle ? 'border border-white/15 bg-white/5' : 'bg-amber-500') + (disabled ? ' opacity-40' : '')}
    >
      <Text className={'text-center text-xs font-bold ' + (subtle ? 'text-white' : 'text-slate-950')}>{title}</Text>
    </TouchableOpacity>
  );
}

export function PersonalStudyScreen() {
  const navigation = useNavigation<any>();
  const [tab, setTab] = useState<StudyTab>('plans');
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<string | null>(null);

  const [planTitle, setPlanTitle] = useState('');
  const [planDescription, setPlanDescription] = useState('');
  const [planStartDate, setPlanStartDate] = useState('');
  const [planTargetDate, setPlanTargetDate] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [scriptureReference, setScriptureReference] = useState('');
  const [jottingContent, setJottingContent] = useState('');

  const refresh = useCallback(async () => {
    const fresh = await refreshPersonalStudySpace();
    setSnapshot(fresh);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const session = await getMobileSessionContext();
    if (!session) {
      setSnapshot(initialSnapshot);
      setLoading(false);
      return;
    }
    const cached = await getCachedPersonalStudySpace();
    setSnapshot(cached);
    setLoading(false);
    void refresh().catch(() => undefined);
  }, [refresh]);

  useEffect(() => { void load(); }, [load]);

  const savePlan = async () => {
    if (!planTitle.trim()) {
      Alert.alert('Study plan', 'Enter a title before saving.');
      return;
    }
    setSaving(true);
    try {
      await createPersonalStudyPlan({
        title: planTitle,
        description: planDescription,
        startDate: planStartDate,
        targetDate: planTargetDate,
      });
      setPlanTitle('');
      setPlanDescription('');
      setPlanStartDate('');
      setPlanTargetDate('');
      setFormOpen(false);
      await refresh();
    } catch (error) {
      Alert.alert('Study plan', error instanceof Error ? error.message : 'Unable to save the plan.');
    } finally {
      setSaving(false);
    }
  };

  const saveNote = async () => {
    if (!noteTitle.trim() || !noteContent.trim()) {
      Alert.alert('Study note', 'Enter both a title and note content.');
      return;
    }
    setSaving(true);
    try {
      await savePersonalStudyNote({
        id: editingNote ?? undefined,
        title: noteTitle,
        content: noteContent,
        scriptureReference,
      });
      setNoteTitle('');
      setNoteContent('');
      setScriptureReference('');
      setEditingNote(null);
      setFormOpen(false);
      await refresh();
    } catch (error) {
      Alert.alert('Study note', error instanceof Error ? error.message : 'Unable to save the note.');
    } finally {
      setSaving(false);
    }
  };

  const saveJotting = async () => {
    if (!jottingContent.trim()) return;
    setSaving(true);
    try {
      await createPersonalStudyJotting(jottingContent);
      setJottingContent('');
      setFormOpen(false);
      await refresh();
    } catch (error) {
      Alert.alert('Study jotting', error instanceof Error ? error.message : 'Unable to save the jotting.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = (resource: 'personal_study_plans' | 'personal_study_notes' | 'personal_study_jottings', id: string) => {
    Alert.alert('Delete this item?', 'It will be removed from this device and your account after the next successful sync.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await deletePersonalStudyRecord(resource, id);
              await refresh();
            } catch (error) {
              Alert.alert('Personal Study', error instanceof Error ? error.message : 'Unable to delete the item.');
            }
          })();
        },
      },
    ]);
  };

  const editNote = (note: PersonalStudyNote) => {
    setTab('notes');
    setEditingNote(note.id);
    setNoteTitle(note.title);
    setNoteContent(note.content);
    setScriptureReference(note.scripture_reference ?? '');
    setFormOpen(true);
  };

  const openForm = () => {
    setEditingNote(null);
    setFormOpen((value) => !value);
  };

  const tabButton = (value: StudyTab, title: string) => (
    <TouchableOpacity
      accessibilityRole="tab"
      accessibilityState={{ selected: tab === value }}
      onPress={() => { setTab(value); setFormOpen(false); setEditingNote(null); }}
      className={'flex-1 min-h-11 rounded-xl px-2 py-3 ' + (tab === value ? 'bg-amber-500' : 'bg-white/5 border border-white/10')}
    >
      <Text className={'text-center text-xs font-bold ' + (tab === value ? 'text-slate-950' : 'text-white/75')}>{title}</Text>
    </TouchableOpacity>
  );

  const renderPlan = (plan: PersonalStudyPlan) => (
    <View key={plan.id} className="mb-3 rounded-2xl border border-white/10 bg-white/5 p-4">
      <View className="flex-row items-start justify-between">
        <View className="flex-1 pr-3">
          <Text className="text-white text-sm font-bold">{plan.title}</Text>
          {!!plan.description && <Text className="mt-2 text-white/65 text-xs leading-5">{plan.description}</Text>}
          <Text className="mt-2 text-white/40 text-[10px]">
            {plan.start_date || 'No start date'} · {plan.target_date || 'No target date'}
          </Text>
          <Text className="mt-1 text-amber-300 text-[10px] uppercase">{plan.status}</Text>
        </View>
        <TouchableOpacity onPress={() => confirmDelete('personal_study_plans', plan.id)} className="min-h-11 min-w-11 items-center justify-center">
          <Text className="text-rose-300 text-xs">Delete</Text>
        </TouchableOpacity>
      </View>
      <ActionButton
        title={plan.status === 'completed' ? 'Reopen plan' : 'Mark completed'}
        subtle
        onPress={() => void setPersonalStudyPlanStatus(plan.id, plan.status === 'completed' ? 'active' : 'completed').then(refresh).catch((error) => Alert.alert('Study plan', error.message))}
      />
    </View>
  );

  const renderNote = (note: PersonalStudyNote) => (
    <View key={note.id} className="mb-3 rounded-2xl border border-white/10 bg-white/5 p-4">
      <Text className="text-white text-sm font-bold">{note.title}</Text>
      {!!note.scripture_reference && <Text className="mt-1 text-amber-300 text-xs">{note.scripture_reference}</Text>}
      <Text className="mt-2 text-white/75 text-xs leading-5">{note.content}</Text>
      <View className="mt-3 flex-row gap-2">
        <View className="flex-1"><ActionButton title="Edit note" subtle onPress={() => editNote(note)} /></View>
        <View className="flex-1"><ActionButton title="Delete" subtle onPress={() => confirmDelete('personal_study_notes', note.id)} /></View>
      </View>
    </View>
  );

  const renderJotting = (jotting: PersonalStudyJotting) => (
    <View key={jotting.id} className="mb-3 rounded-2xl border border-white/10 bg-white/5 p-4">
      <Text className="text-white text-xs leading-5">{jotting.content}</Text>
      <Text className="mt-2 text-white/40 text-[10px]">{new Date(jotting.created_at).toLocaleString()}</Text>
      <TouchableOpacity onPress={() => confirmDelete('personal_study_jottings', jotting.id)} className="mt-2 min-h-11 justify-center self-start">
        <Text className="text-rose-300 text-xs">Delete jotting</Text>
      </TouchableOpacity>
    </View>
  );

  return (
    <View className="flex-1 bg-slate-900">
      <NavBar title="Personal Study Space" onBack={() => navigation.goBack()} />
      <ScrollView className="flex-1 px-4" contentContainerStyle={{ paddingBottom: 40 }}>
        <View className="mt-3 rounded-2xl border border-white/10 bg-white/5 p-4">
          <Text className="text-white text-sm font-semibold">Your private study workspace</Text>
          <Text className="mt-1 text-white/55 text-xs leading-5">Plans, study notes and quick jottings are private to your account and saved on this device for offline use.</Text>
          <View className="mt-3 flex-row flex-wrap items-center justify-between gap-2">
            <Text className="text-[11px] text-amber-300">
              {snapshot.pendingSyncCount > 0 ? snapshot.pendingSyncCount + ' change(s) waiting to sync' : snapshot.offline ? 'Offline · showing saved copies' : 'All changes synced'}
            </Text>
            <TouchableOpacity onPress={() => void refresh().catch(() => undefined)} className="min-h-11 justify-center px-2">
              <Text className="text-white/70 text-xs">Refresh</Text>
            </TouchableOpacity>
          </View>
        </View>

        <View className="mt-4 flex-row gap-2">
          {tabButton('plans', 'Plans')}
          {tabButton('notes', 'Notes')}
          {tabButton('jottings', 'Jottings')}
        </View>

        <View className="mt-4 flex-row items-center justify-between">
          <Text className="text-white text-base font-bold">
            {tab === 'plans' ? 'Study plans' : tab === 'notes' ? 'Study notes' : 'Quick jottings'}
          </Text>
          <ActionButton title={formOpen ? 'Close' : tab === 'plans' ? 'New plan' : tab === 'notes' ? 'New note' : 'New jotting'} onPress={openForm} />
        </View>

        {formOpen && tab === 'plans' && (
          <View className="mt-3 rounded-2xl border border-white/10 bg-white/5 p-4">
            <TextInput value={planTitle} onChangeText={setPlanTitle} placeholder="Plan title" placeholderTextColor="#94a3b8" className="mb-2 rounded-xl border border-white/10 bg-slate-950 p-3 text-white" />
            <TextInput value={planDescription} onChangeText={setPlanDescription} placeholder="Description (optional)" placeholderTextColor="#94a3b8" multiline className="mb-2 rounded-xl border border-white/10 bg-slate-950 p-3 text-white" />
            <TextInput value={planStartDate} onChangeText={setPlanStartDate} placeholder="Start date · YYYY-MM-DD" placeholderTextColor="#94a3b8" className="mb-2 rounded-xl border border-white/10 bg-slate-950 p-3 text-white" />
            <TextInput value={planTargetDate} onChangeText={setPlanTargetDate} placeholder="Target date · YYYY-MM-DD" placeholderTextColor="#94a3b8" className="mb-3 rounded-xl border border-white/10 bg-slate-950 p-3 text-white" />
            <ActionButton title={saving ? 'Saving…' : 'Save plan'} disabled={saving} onPress={() => void savePlan()} />
          </View>
        )}

        {formOpen && tab === 'notes' && (
          <View className="mt-3 rounded-2xl border border-white/10 bg-white/5 p-4">
            <TextInput value={noteTitle} onChangeText={setNoteTitle} placeholder="Note title" placeholderTextColor="#94a3b8" className="mb-2 rounded-xl border border-white/10 bg-slate-950 p-3 text-white" />
            <TextInput value={scriptureReference} onChangeText={setScriptureReference} placeholder="Scripture reference (optional)" placeholderTextColor="#94a3b8" className="mb-2 rounded-xl border border-white/10 bg-slate-950 p-3 text-white" />
            <TextInput value={noteContent} onChangeText={setNoteContent} placeholder="Write your study note…" placeholderTextColor="#94a3b8" multiline textAlignVertical="top" className="mb-3 min-h-32 rounded-xl border border-white/10 bg-slate-950 p-3 text-white" />
            <ActionButton title={saving ? 'Saving…' : editingNote ? 'Update note' : 'Save note'} disabled={saving} onPress={() => void saveNote()} />
          </View>
        )}

        {formOpen && tab === 'jottings' && (
          <View className="mt-3 rounded-2xl border border-white/10 bg-white/5 p-4">
            <TextInput value={jottingContent} onChangeText={setJottingContent} placeholder="Capture a thought while you study…" placeholderTextColor="#94a3b8" multiline textAlignVertical="top" className="mb-3 min-h-28 rounded-xl border border-white/10 bg-slate-950 p-3 text-white" />
            <ActionButton title={saving ? 'Saving…' : 'Save jotting'} disabled={saving} onPress={() => void saveJotting()} />
          </View>
        )}

        {loading && <ActivityIndicator color="#f59e0b" className="mt-8" />}
        {!loading && tab === 'plans' && snapshot.plans.map(renderPlan)}
        {!loading && tab === 'notes' && snapshot.notes.map(renderNote)}
        {!loading && tab === 'jottings' && snapshot.jottings.map(renderJotting)}
        {!loading && tab === 'plans' && snapshot.plans.length === 0 && <Text className="mt-8 text-center text-white/40 text-xs">No plans saved yet. Create your first study plan.</Text>}
        {!loading && tab === 'notes' && snapshot.notes.length === 0 && <Text className="mt-8 text-center text-white/40 text-xs">No notes saved yet. Capture what you learn.</Text>}
        {!loading && tab === 'jottings' && snapshot.jottings.length === 0 && <Text className="mt-8 text-center text-white/40 text-xs">No jottings saved yet.</Text>}
      </ScrollView>
    </View>
  );
}
