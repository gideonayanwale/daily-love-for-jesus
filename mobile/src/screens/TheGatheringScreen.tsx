import React, { useEffect, useState } from 'react';
import { Alert, ActivityIndicator, ScrollView, Text, TextInput, TouchableOpacity, View, Linking } from 'react-native';
import { Audio } from 'expo-av';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import { NavBar } from '../components/NavBar';
import GlassCard from '../components/GlassCard';
import { mobileGatheringApi, MobileGatheringPost, MobileAttachment } from '../lib/api-client';
import { getMobileSessionContext } from '../lib/supabase';
import {
  getPendingGatheringPosts,
  getPendingGatheringThreads,
  getUnattachedGatheringMedia,
  queueGatheringVoiceNote,
  discardUnattachedGatheringVoiceNote,
  queueGatheringPost,
  queueGatheringThread,
  syncGatheringOutbox,
} from '../lib/gatheringStorage';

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
  const [localMediaIds, setLocalMediaIds] = useState<string[]>([]);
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
          const [list, savedVoiceNotes] = await Promise.all([
            mobileGatheringApi.getBoxes(),
            getUnattachedGatheringMedia(),
          ]);
          if (alive) {
            setBoxes(list);
            setLocalMediaIds(savedVoiceNotes.map((item) => item.id));
          }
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
    const loadThreads = async () => {
      try {
        const items = await mobileGatheringApi.getThreads(activeBoxId);
        const pending = await getPendingGatheringThreads(activeBoxId);
        const merged = [...pending, ...items.filter((item) => !pending.some((local) => local.id === item.id))];
        if (alive) setThreads(merged);
      } catch {
        const pending = await getPendingGatheringThreads(activeBoxId);
        if (alive) setThreads(pending);
      }
    };
    void loadThreads();
    const interval = setInterval(loadThreads, 10000);
    return () => { alive = false; clearInterval(interval); };
  }, [activeBoxId]);

  useEffect(() => {
    if (!activeThreadId) { setPosts([]); return; }
    let alive = true;
    const load = async () => {
      try {
        const items = await mobileGatheringApi.getPosts(activeThreadId);
        const pending = await getPendingGatheringPosts(activeThreadId);
        const merged = [...items, ...pending.filter((local) => !items.some((remote) => remote.id === local.id))];
        if (alive) setPosts(merged);
      } catch {
        const pending = await getPendingGatheringPosts(activeThreadId);
        if (alive) setPosts(pending);
      }
    };
    void load();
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

        const saved = await queueGatheringVoiceNote(uri);
        setLocalMediaIds((items) => items.includes(saved.id) ? items : [...items, saved.id]);
        Alert.alert(
          'Voice note saved on this device',
          'The recording is stored in private app storage and will upload automatically when its discussion or reply is sent.',
        );
      } catch (error) {
        setRecording(null);
        Alert.alert('Voice note', error instanceof Error ? error.message : 'Unable to save the recording on this device.');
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

  async function removeSavedVoiceNote(mediaId: string) {
    try {
      await discardUnattachedGatheringVoiceNote(mediaId);
      setLocalMediaIds((items) => items.filter((id) => id !== mediaId));
    } catch (error) {
      Alert.alert('Voice note', error instanceof Error ? error.message : 'Unable to remove this saved voice note.');
    }
  }

function isNetworkFailure(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return /network request failed|networkerror|failed to fetch|fetch failed|offline|timed out|timeout/i.test(message)
      && !/HTTP\s+[45]\d\d/i.test(message);
  }

  async function submit() {
    if (!activeBoxId || !boxIsOpen || saving) return;
    if (!message.trim() && attachments.length === 0 && localMediaIds.length === 0) {
      Alert.alert('Message required', 'Write a message or record a voice note.');
      return;
    }
    if (!activeThreadId && !title.trim()) {
      Alert.alert('Discussion title required', 'Enter a title before starting a discussion.');
      return;
    }

    setSaving(true);
    try {
      const session = await getMobileSessionContext();
      if (!session) throw new Error('Sign in before posting to The Gathering.');
      const clientMutationId = Crypto.randomUUID();
      const initialPostMutationId = activeThreadId ? undefined : Crypto.randomUUID();
      const network = await NetInfo.fetch();
      const online = Boolean(network.isConnected && network.isInternetReachable !== false);

      if (!activeThreadId) {
        // Write the complete mutation to SQLite before attempting the network.
        const created = await queueGatheringThread({
          clientMutationId,
          initialPostMutationId: initialPostMutationId!,
          boxId: activeBoxId,
          title,
          body: message,
          attachments,
          localMediaIds,
        });
        setLocalMediaIds([]);
        setThreadId(created.id);
        setThreads((items) => [created, ...items.filter((item) => item.id !== created.id)]);
        setTitle('');
        setPosts(await getPendingGatheringPosts(created.id));

        if (online) {
          await syncGatheringOutbox();
          const stillPending = await getPendingGatheringThreads(activeBoxId);
          if (stillPending.some((item) => item.id === created.id)) {
            Alert.alert('Saved on this device', 'Your discussion is stored locally and will retry. The server has not acknowledged it yet.');
          } else {
            const [remoteThreads, remotePosts] = await Promise.all([
              mobileGatheringApi.getThreads(activeBoxId),
              mobileGatheringApi.getPosts(created.id),
            ]);
            setThreads(remoteThreads);
            setPosts(remotePosts);
          }
        } else {
          Alert.alert('Saved on this device', 'Your discussion will be posted when the internet connection returns.');
        }
      } else {
        const queued = await queueGatheringPost({
          clientMutationId,
          threadId: activeThreadId,
          body: message,
          parentPostId: replyTo?.id,
          attachments,
          localMediaIds,
        });
        setLocalMediaIds([]);
        setPosts((items) => [...items.filter((item) => item.id !== queued.id), queued]);

        if (online) {
          await syncGatheringOutbox();
          const pending = await getPendingGatheringPosts(activeThreadId);
          if (pending.some((item) => item.id === queued.id)) {
            setPosts((items) => [
              ...items.filter((item) => item.id !== queued.id),
              ...pending.filter((item) => item.id === queued.id),
            ]);
            Alert.alert('Saved on this device', 'Your reply is stored locally and will retry. The server has not acknowledged it yet.');
          } else {
            const [remotePosts, pendingPosts] = await Promise.all([
              mobileGatheringApi.getPosts(activeThreadId),
              getPendingGatheringPosts(activeThreadId),
            ]);
            setPosts([
              ...remotePosts,
              ...pendingPosts.filter((item) => !remotePosts.some((remote) => remote.id === item.id)),
            ]);
          }
        } else {
          Alert.alert('Saved on this device', 'Your reply will be posted when the internet connection returns.');
        }
      }

      setMessage('');
      setReplyTo(null);
      setAttachments([]);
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
        <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mb-3">
          {boxes.map((box) => <TouchableOpacity key={box.id} onPress={() => { setBoxId(box.id); setThreadId(null); }} className={`mr-2 rounded-xl border px-3 py-2 ${activeBoxId === box.id ? 'border-amber-400 bg-amber-500/20' : 'border-white/10 bg-white/5'}`}><Text className="text-white text-xs font-semibold">{box.title} · {box.status}</Text></TouchableOpacity>)}
        </ScrollView>
        <View className="flex-row items-center justify-between mb-2"><Text className="text-white font-bold text-base">Discussions</Text><TouchableOpacity disabled={!eligibility.identityProtectionConfigured} onPress={() => { setThreadId("__new__"); setReplyTo(null); }}><Text className={`text-xs font-semibold ${eligibility.identityProtectionConfigured ? "text-amber-300" : "text-white/30"}`}>New discussion</Text></TouchableOpacity></View>
        {threads.map((thread) => <TouchableOpacity key={thread.id} onPress={() => setThreadId(thread.id)} className={`mb-2 rounded-xl p-3 border ${activeThreadId === thread.id ? 'border-amber-400 bg-amber-500/10' : 'border-white/10 bg-white/5'}`}><Text className="text-white text-sm font-semibold">{thread.title}</Text>{thread.pendingSync && <Text className="text-amber-300 text-[10px] mt-1">Saved on this device · waiting to sync</Text>}<Text className="text-white/40 text-xs mt-1">{thread.status}</Text></TouchableOpacity>)}
        {!threads.length && <Text className="text-white/50 text-xs mb-3">No discussions yet. Start one below.</Text>}
        {posts.map((post) => <View key={post.id} className={`mb-2 rounded-xl border border-white/10 bg-white/5 p-3 ${post.parentPostId ? 'ml-5' : ''}`}><Text className="text-amber-300 text-xs font-semibold">{post.authorAlias}</Text><Text className="text-white text-sm mt-2">{post.body}</Text>{post.status === 'pending' && <Text className="text-amber-300 text-[10px] mt-2">Saved on this device · waiting to sync</Text>}{Number((post as any).pendingMediaCount ?? 0) > 0 && <Text className="text-amber-200 text-[10px] mt-1">{(post as any).pendingMediaCount} voice note(s) waiting to upload</Text>}{post.attachments?.map((asset) => <TouchableOpacity key={asset.publicId} onPress={() => Linking.openURL(asset.url)} className="mt-2"><Text className="text-amber-300 text-xs underline">Open attachment</Text></TouchableOpacity>)}<TouchableOpacity disabled={!eligibility.identityProtectionConfigured} onPress={() => setReplyTo(post)} className="mt-3"><Text className={`text-xs ${eligibility.identityProtectionConfigured ? "text-amber-300" : "text-white/30"}`}>Reply</Text></TouchableOpacity></View>)}
        <GlassCard title={activeThreadId ? 'Add an anonymous reply' : 'Start a discussion'}>
          {!boxIsOpen && <Text className="text-white/50 text-xs mb-2">This suggestion box is closed. Existing discussions remain readable.</Text>}
          {replyTo && <Text className="text-amber-300 text-xs mb-2">Replying to {replyTo.authorAlias}</Text>}
          {!activeThreadId && <TextInput value={title} onChangeText={setTitle} placeholder="Discussion title" placeholderTextColor="#94a3b8" className="mb-3 rounded-xl border border-white/10 bg-white/5 p-3 text-white" />}
          <TextInput value={message} onChangeText={setMessage} multiline placeholder="Write your message…" placeholderTextColor="#94a3b8" className="min-h-24 rounded-xl border border-white/10 bg-white/5 p-3 text-white" />
          {attachments.map((asset) => <Text key={asset.publicId} className="text-emerald-300 text-xs mt-2">Voice note attached</Text>)}
          {localMediaIds.length > 0 && (
            <View className="mt-2 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3">
              <Text className="text-amber-200 text-xs font-semibold">
                {localMediaIds.length} voice note(s) saved privately on this device
              </Text>
              {localMediaIds.map((mediaId, index) => (
                <View key={mediaId} className="mt-2 flex-row items-center justify-between">
                  <Text className="text-white/70 text-xs">Voice note {index + 1} · waiting to upload</Text>
                  <TouchableOpacity onPress={() => void removeSavedVoiceNote(mediaId)} className="min-h-11 justify-center px-2">
                    <Text className="text-rose-300 text-xs">Remove</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          )}
          {localMediaIds.length > 0 && (
            <View className="mt-2 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3">
              <Text className="text-amber-200 text-xs font-semibold">
                {localMediaIds.length} voice note(s) saved privately on this device
              </Text>
              {localMediaIds.map((mediaId, index) => (
                <View key={mediaId} className="mt-2 flex-row items-center justify-between">
                  <Text className="text-white/70 text-xs">Voice note {index + 1} · waiting to upload</Text>
                  <TouchableOpacity onPress={() => void removeSavedVoiceNote(mediaId)} className="min-h-11 justify-center px-2">
                    <Text className="text-rose-300 text-xs">Remove</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          )}
          <View className="flex-row gap-2 mt-3">
            <TouchableOpacity disabled={!eligibility.identityProtectionConfigured} onPress={() => void recordVoiceNote()} className="flex-1 rounded-xl border border-white/20 p-3"><Text className="text-white text-center text-xs">{recording ? 'Stop & save voice note' : 'Record voice note'}</Text></TouchableOpacity>
            <TouchableOpacity disabled={saving || !eligibility.identityProtectionConfigured || !boxIsOpen} onPress={() => void submit()} className="flex-1 rounded-xl bg-amber-500 p-3 opacity-100"><Text className="text-slate-950 text-center text-xs font-bold">{saving ? 'Sending…' : 'Post anonymously'}</Text></TouchableOpacity>
          </View>
          <Text className="text-white/40 text-[10px] mt-3">Contributions are retained. Ordinary deletion is unavailable.</Text>
        </GlassCard>
      </ScrollView>
    </View>
  );
}
