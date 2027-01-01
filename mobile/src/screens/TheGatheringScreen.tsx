import React, { useEffect, useState } from 'react';
import { Alert, ActivityIndicator, ScrollView, Text, TextInput, TouchableOpacity, View, Linking } from 'react-native';
import { Audio } from 'expo-av';
import { NavBar } from '../components/NavBar';
import GlassCard from '../components/GlassCard';
import { mobileGatheringApi, MobileGatheringPost, MobileAttachment } from '../lib/api-client';

export function TheGatheringScreen() {
  const [eligibility, setEligibility] = useState<any>(null);
  const [boxes, setBoxes] = useState<any[]>([]);
  const [boxId, setBoxId] = useState<string | null>(null);
  const [threads, setThreads] = useState<any[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [posts, setPosts] = useState<MobileGatheringPost[]>([]);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [replyTo, setReplyTo] = useState<MobileGatheringPost | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [recording, setRecording] = useState<Audio.Recording | null>(null);
  const [attachments, setAttachments] = useState<MobileAttachment[]>([]);
  const [showBoxForm, setShowBoxForm] = useState(false);
  const [boxTitle, setBoxTitle] = useState('');
  const [boxDescription, setBoxDescription] = useState('');

  const activeBoxId = boxId ?? boxes[0]?.id ?? null;
  const activeThreadId = threadId === '__new__' ? null : threadId ?? threads[0]?.id ?? null;
  const activeBox = boxes.find((box) => box.id === activeBoxId);
  const boxIsOpen = activeBox?.status === 'active';

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const status = await mobileGatheringApi.getEligibility();
        if (!alive) return;
        setEligibility(status);
        if (status.eligible) {
          const list = await mobileGatheringApi.getBoxes();
          if (alive) setBoxes(list);
        }
      } catch (error) {
        Alert.alert('The Gathering', error instanceof Error ? error.message : 'Unable to check membership.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!activeBoxId) { setThreads([]); return; }
    let alive = true;
    const loadThreads = () => mobileGatheringApi.getThreads(activeBoxId).then((items) => { if (alive) setThreads(items); }).catch(() => {});
    loadThreads();
    const interval = setInterval(loadThreads, 10000);
    return () => { alive = false; clearInterval(interval); };
  }, [activeBoxId]);

  useEffect(() => {
    if (!activeThreadId) { setPosts([]); return; }
    let alive = true;
    const load = () => mobileGatheringApi.getPosts(activeThreadId).then((items) => { if (alive) setPosts(items); }).catch(() => {});
    load();
    const interval = setInterval(load, 5000);
    return () => { alive = false; clearInterval(interval); };
  }, [activeThreadId]);

  async function recordVoiceNote() {
    if (recording) {
      try {
        await recording.stopAndUnloadAsync();
        const uri = recording.getURI();
        setRecording(null);
        if (!uri) return;
        const signed = await mobileGatheringApi.uploadSignature('video');
        const form = new FormData();
        Object.entries(signed.fields).forEach(([key, value]) => form.append(key, String(value)));
        form.append('file', { uri, name: 'voice-note.m4a', type: 'audio/m4a' } as any);
        const response = await fetch(signed.uploadUrl, { method: 'POST', body: form });
        const asset = await response.json();
        if (!response.ok || !asset.secure_url || !asset.public_id) throw new Error(asset.error?.message || 'Voice upload failed.');
        setAttachments((items) => [...items, {
          url: asset.secure_url,
          publicId: asset.public_id,
          resourceType: 'video',
          mimeType: 'audio/m4a',
          bytes: asset.bytes ?? 0,
          format: asset.format,
          version: asset.version,
        }]);
      } catch (error) {
        setRecording(null);
        Alert.alert('Voice note', error instanceof Error ? error.message : 'Unable to upload voice note.');
      }
      return;
    }
    try {
      const permission = await Audio.requestPermissionsAsync();
      if (!permission.granted) throw new Error('Microphone permission is required.');
      await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
      const created = new Audio.Recording();
      await created.prepareToRecordAsync(Audio.RecordingOptionsPresets.HIGH_QUALITY);
      await created.startAsync();
      setRecording(created);
    } catch (error) {
      Alert.alert('Voice note', error instanceof Error ? error.message : 'Recording is unavailable.');
    }
  }

  async function submit() {
    if (!activeBoxId || !boxIsOpen || saving) return;
    if (!message.trim() && attachments.length === 0) {
      Alert.alert('Message required', 'Write a message or record a voice note.');
      return;
    }
    setSaving(true);
    try {
      if (!activeThreadId) {
        if (!title.trim()) throw new Error('Enter a discussion title.');
        const created = await mobileGatheringApi.createThread(activeBoxId, title, message, attachments);
        setThreadId(created.id);
        setTitle('');
      } else {
        await mobileGatheringApi.createPost(activeThreadId, message, replyTo?.id, attachments);
      }
      setMessage('');
      setReplyTo(null);
      setAttachments([]);
      if (activeBoxId) setThreads(await mobileGatheringApi.getThreads(activeBoxId));
      if (activeThreadId) setPosts(await mobileGatheringApi.getPosts(activeThreadId));
    } catch (error) {
      Alert.alert('The Gathering', error instanceof Error ? error.message : 'Unable to post.');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <View className="flex-1 bg-slate-900 items-center justify-center"><ActivityIndicator color="#f59e0b" /></View>;
  if (!eligibility?.eligible) {
    return <View className="flex-1 bg-slate-900"><NavBar title="The Gathering" /><View className="p-5"><GlassCard title="Community membership required"><Text className="text-white/70 text-sm mb-4">Join at least one community before accessing this shared arena.</Text><TouchableOpacity onPress={() => Alert.alert('Community', 'Open the Community tab from the home screen to join a group.')} className="rounded-xl bg-amber-500 p-3"><Text className="text-slate-950 text-center font-bold">Go to Community</Text></TouchableOpacity></GlassCard></View></View>;
  }

  return (
    <View className="flex-1 bg-slate-900">
      <NavBar title="The Gathering" />
      <ScrollView className="flex-1 p-4" contentContainerStyle={{ paddingBottom: 40 }}>
        <GlassCard title="Anonymous community arena" subtitle="Your account identity is hidden from other participants.">
          <Text className="text-white/70 text-xs leading-5">Your account-to-alias mapping is encrypted separately. Discussion content is readable to eligible members. Voice recordings may identify the speaker.</Text>
        </GlassCard>
        {!eligibility.identityProtectionConfigured && <GlassCard title="Posting temporarily unavailable"><Text className="text-rose-200 text-xs">The server identity encryption key is not configured. You can read discussions, but cannot contribute yet.</Text></GlassCard>}
        <View className="flex-row items-center justify-between mt-3 mb-2"><Text className="text-white font-bold text-base">Suggestion boxes</Text>{eligibility.canManageBoxes && <TouchableOpacity onPress={() => setShowBoxForm((value) => !value)}><Text className="text-amber-300 text-xs">Create box</Text></TouchableOpacity>}</View>
        {showBoxForm && <GlassCard title="New suggestion box"><TextInput value={boxTitle} onChangeText={setBoxTitle} placeholder="Box title" placeholderTextColor="#94a3b8" className="mb-2 rounded-xl border border-white/10 bg-white/5 p-3 text-white" /><TextInput value={boxDescription} onChangeText={setBoxDescription} placeholder="Description" placeholderTextColor="#94a3b8" multiline className="rounded-xl border border-white/10 bg-white/5 p-3 text-white" /><TouchableOpacity onPress={async () => { try { await mobileGatheringApi.createBox(boxTitle, boxDescription); setBoxTitle(''); setBoxDescription(''); setShowBoxForm(false); setBoxes(await mobileGatheringApi.getBoxes()); } catch (error) { Alert.alert('Suggestion box', error instanceof Error ? error.message : 'Unable to create box.'); } }} className="mt-3 rounded-xl bg-amber-500 p-3"><Text className="text-slate-950 text-center text-xs font-bold">Create box</Text></TouchableOpacity></GlassCard>}
        <View className="mb-3 flex-row flex-wrap">
          {boxes.map((box) => (
            <TouchableOpacity
              key={box.id}
              onPress={() => { setBoxId(box.id); setThreadId(null); }}
              className={`mb-2 mr-2 max-w-full rounded-xl border px-3 py-2 ${activeBoxId === box.id ? 'border-amber-400 bg-amber-500/20' : 'border-white/10 bg-white/5'}`}
              style={{ maxWidth: '100%' }}
            >
              <Text className="shrink text-white text-xs font-semibold" style={{ flexShrink: 1 }}>
                {box.title} · {box.status}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
        <View className="flex-row items-center justify-between mb-2"><Text className="text-white font-bold text-base">Discussions</Text><TouchableOpacity disabled={!eligibility.identityProtectionConfigured} onPress={() => { setThreadId("__new__"); setReplyTo(null); }}><Text className={`text-xs font-semibold ${eligibility.identityProtectionConfigured ? "text-amber-300" : "text-white/30"}`}>New discussion</Text></TouchableOpacity></View>
        {threads.map((thread) => <TouchableOpacity key={thread.id} onPress={() => setThreadId(thread.id)} className={`mb-2 rounded-xl p-3 border ${activeThreadId === thread.id ? 'border-amber-400 bg-amber-500/10' : 'border-white/10 bg-white/5'}`}><Text className="text-white text-sm font-semibold">{thread.title}</Text><Text className="text-white/40 text-xs mt-1">{thread.status}</Text></TouchableOpacity>)}
        {!threads.length && <Text className="text-white/50 text-xs mb-3">No discussions yet. Start one below.</Text>}
        {posts.map((post) => <View key={post.id} className={`mb-2 rounded-xl border border-white/10 bg-white/5 p-3 ${post.parentPostId ? 'ml-5' : ''}`}><Text className="text-amber-300 text-xs font-semibold">{post.authorAlias}</Text><Text className="text-white text-sm mt-2">{post.body}</Text>{post.attachments?.map((asset) => <TouchableOpacity key={asset.publicId} onPress={() => Linking.openURL(asset.url)} className="mt-2"><Text className="text-amber-300 text-xs underline">Open attachment</Text></TouchableOpacity>)}<TouchableOpacity disabled={!eligibility.identityProtectionConfigured} onPress={() => setReplyTo(post)} className="mt-3"><Text className={`text-xs ${eligibility.identityProtectionConfigured ? "text-amber-300" : "text-white/30"}`}>Reply</Text></TouchableOpacity></View>)}
        <GlassCard title={activeThreadId ? 'Add an anonymous reply' : 'Start a discussion'}>
          {!boxIsOpen && <Text className="text-white/50 text-xs mb-2">This suggestion box is closed. Existing discussions remain readable.</Text>}
          {replyTo && <Text className="text-amber-300 text-xs mb-2">Replying to {replyTo.authorAlias}</Text>}
          {!activeThreadId && <TextInput value={title} onChangeText={setTitle} placeholder="Discussion title" placeholderTextColor="#94a3b8" className="mb-3 rounded-xl border border-white/10 bg-white/5 p-3 text-white" />}
          <TextInput value={message} onChangeText={setMessage} multiline placeholder="Write your message…" placeholderTextColor="#94a3b8" className="min-h-24 rounded-xl border border-white/10 bg-white/5 p-3 text-white" />
          {attachments.map((asset) => <Text key={asset.publicId} className="text-emerald-300 text-xs mt-2">Voice note attached</Text>)}
          <View className="flex-row gap-2 mt-3">
            <TouchableOpacity disabled={!eligibility.identityProtectionConfigured} onPress={() => void recordVoiceNote()} className="flex-1 rounded-xl border border-white/20 p-3"><Text className="text-white text-center text-xs">{recording ? 'Stop & upload voice note' : 'Record voice note'}</Text></TouchableOpacity>
            <TouchableOpacity disabled={saving || !eligibility.identityProtectionConfigured || !boxIsOpen} onPress={() => void submit()} className="flex-1 rounded-xl bg-amber-500 p-3 opacity-100"><Text className="text-slate-950 text-center text-xs font-bold">{saving ? 'Sending…' : 'Post anonymously'}</Text></TouchableOpacity>
          </View>
          <Text className="text-white/40 text-[10px] mt-3">Contributions are retained. Ordinary deletion is unavailable.</Text>
        </GlassCard>
      </ScrollView>
    </View>
  );
}
