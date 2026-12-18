import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NavBar } from '../components/NavBar';
import GlassCard from '../components/GlassCard';
import { mobileReadingJourneyApi } from '../lib/api-client';

export function ReadingJourneyScreen() {
  const navigation = useNavigation<any>();
  const [catalog, setCatalog] = useState<any[]>([]);
  const [active, setActive] = useState<any>(null);
  const [analytics, setAnalytics] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showPlanPicker, setShowPlanPicker] = useState(false);

  async function refresh() {
    const [plans, current, stats] = await Promise.all([
      mobileReadingJourneyApi.getCatalog(),
      mobileReadingJourneyApi.getActive(),
      mobileReadingJourneyApi.getAnalytics(),
    ]);
    setCatalog(plans);
    setActive(current);
    setAnalytics(stats);
  }

  useEffect(() => {
    refresh().catch((error) => Alert.alert('Reading Journey', error.message)).finally(() => setLoading(false));
    const interval = setInterval(() => { void refresh().catch(() => {}); }, 30000);
    return () => clearInterval(interval);
  }, []);

  async function start(planId: string) {
    setSaving(true);
    try {
      await mobileReadingJourneyApi.start(planId);
      await refresh();
      setShowPlanPicker(false);
    } catch (error) {
      Alert.alert('Reading plan', error instanceof Error ? error.message : 'Unable to start plan.');
    } finally { setSaving(false); }
  }

  async function complete(bookNumber: number, chapter: number) {
    setSaving(true);
    try {
      const result = await mobileReadingJourneyApi.completeChapter(bookNumber, chapter);
      await refresh();
      Alert.alert('Reading progress', result.alreadyCompleted ? 'This chapter was already counted.' : 'Chapter marked as read.');
    } catch (error) {
      Alert.alert('Reading progress', error instanceof Error ? error.message : 'Unable to save progress.');
    } finally { setSaving(false); }
  }

  if (loading) return <View className="flex-1 bg-slate-900 items-center justify-center"><ActivityIndicator color="#f59e0b" /></View>;

  const today = active?.days?.find((day: any) => day.dayNumber === active.dayNumber);
  return (
    <View className="flex-1 bg-slate-900">
      <NavBar title="Reading Journey" />
      <ScrollView className="flex-1 p-4" contentContainerStyle={{ paddingBottom: 40 }}>
        {active && !showPlanPicker ? (
          <GlassCard title={active.planName} subtitle={`Day ${active.dayNumber} of ${active.durationDays}`}>
            <View className="h-2 rounded-full bg-white/10 overflow-hidden"><View className="h-2 bg-amber-500" style={{ width: `${Math.min(100, (active.completedDays / active.durationDays) * 100)}%` }} /></View>
            <Text className="text-white/60 text-xs mt-2">{active.completedDays} of {active.durationDays} scheduled days completed.</Text>
            <View className="flex-row gap-2 mt-4"><TouchableOpacity onPress={() => setShowPlanPicker(true)} className="flex-1 rounded-xl border border-white/20 p-3"><Text className="text-white text-center text-xs">Change plan</Text></TouchableOpacity>
              <TouchableOpacity onPress={async () => { await mobileReadingJourneyApi.pause(); await refresh(); }} className="flex-1 rounded-xl border border-white/20 p-3"><Text className="text-white text-center text-xs">Pause</Text></TouchableOpacity>
              <TouchableOpacity onPress={async () => { await mobileReadingJourneyApi.resume(); await refresh(); }} className="flex-1 rounded-xl border border-white/20 p-3"><Text className="text-white text-center text-xs">Resume</Text></TouchableOpacity>
            </View>
            <Text className="text-white font-bold mt-5 mb-2">Today's reading</Text>
            {(today?.readings ?? []).map((item: any) => <View key={`${item.bookNumber}:${item.chapter}`} className="flex-row items-center justify-between border-t border-white/10 py-3"><View className="flex-1"><Text className="text-white text-sm">{item.bookName} {item.chapter}</Text><Text className="text-white/40 text-xs">{item.verseCount} verses</Text></View><TouchableOpacity onPress={() => navigation.navigate('Bible')} className="mr-2 rounded-lg border border-white/20 px-3 py-2"><Text className="text-white text-xs">Read</Text></TouchableOpacity><TouchableOpacity disabled={saving} onPress={() => void complete(item.bookNumber, item.chapter)} className="rounded-lg bg-amber-500 px-3 py-2"><Text className="text-slate-950 text-xs font-bold">Done</Text></TouchableOpacity></View>)}
            {!today?.readings?.length && <Text className="text-white/50 text-xs">No reading assignment for today.</Text>}
          </GlassCard>
        ) : (
          <GlassCard title="Choose a reading plan" subtitle="Previous reading history is preserved when you change plans.">
            {active && <TouchableOpacity onPress={() => setShowPlanPicker(false)} className="mb-3 rounded-xl border border-white/20 p-3"><Text className="text-white text-center text-xs">Keep current plan</Text></TouchableOpacity>}
            {catalog.map((plan) => <View key={plan.id} className="border-t border-white/10 py-3"><Text className="text-white font-semibold">{plan.name}</Text><Text className="text-white/50 text-xs mt-1">{plan.durationDays} days · {plan.scope.replaceAll('_', ' ')}</Text><TouchableOpacity disabled={saving} onPress={() => void start(plan.id)} className="mt-2 rounded-lg bg-amber-500 p-3"><Text className="text-slate-950 text-center text-xs font-bold">Start plan</Text></TouchableOpacity></View>)}
          </GlassCard>
        )}
        <View className="flex-row flex-wrap gap-2">
          <View className="flex-1 min-w-[44%]"><GlassCard title="Books read"><Text className="text-2xl font-bold text-white">{analytics?.booksRead ?? 0}</Text><Text className="text-white/50 text-xs">{analytics?.booksCompleted ?? 0} completed</Text></GlassCard></View>
          <View className="flex-1 min-w-[44%]"><GlassCard title="Chapters read"><Text className="text-2xl font-bold text-white">{analytics?.chaptersRead ?? 0}</Text><Text className="text-white/50 text-xs">{analytics?.versesRead ?? 0} verses covered</Text></GlassCard></View>
          <View className="flex-1 min-w-[44%]"><GlassCard title="Current streak"><Text className="text-2xl font-bold text-white">{analytics?.currentStreak ?? 0} days</Text><Text className="text-white/50 text-xs">Longest: {analytics?.longestStreak ?? 0}</Text></GlassCard></View>
          <View className="flex-1 min-w-[44%]"><GlassCard title="Saved passages"><Text className="text-2xl font-bold text-white">{analytics?.savedPassages ?? 0}</Text><Text className="text-white/50 text-xs">Not counted as completed reading</Text></GlassCard></View>
        </View>
        <View className="flex-row gap-2">
          <View className="flex-1"><GlassCard title="This week"><Text className="text-2xl font-bold text-white">{analytics?.weeklyChapters ?? 0}</Text><Text className="text-white/50 text-xs">Chapters completed</Text></GlassCard></View>
          <View className="flex-1"><GlassCard title="This month"><Text className="text-2xl font-bold text-white">{analytics?.monthlyChapters ?? 0}</Text><Text className="text-white/50 text-xs">Chapters completed</Text></GlassCard></View>
        </View>
        <GlassCard title="Daily reading activity">
          <View className="h-24 flex-row items-end gap-1">
            {(analytics?.dailyActivity ?? []).slice(-14).map((day: any) => <View key={day.date} className="flex-1 rounded-t bg-amber-500" style={{ height: `${Math.max(4, Math.min(100, (day.chapters / Math.max(1, ...((analytics?.dailyActivity ?? []).map((item: any) => item.chapters)))) * 100))}%` }} />)}
          </View>
          <Text className="text-white/40 text-[10px] mt-2">Last 14 days</Text>
        </GlassCard>
        <GlassCard title="Most-read books">
          {(analytics?.mostReadBooks ?? []).slice(0, 5).map((book: any) => <Text key={book.name} className="text-white/70 text-xs py-1">{book.name} · {book.chapters} chapters</Text>)}
          {!(analytics?.mostReadBooks ?? []).length && <Text className="text-white/40 text-xs">No completed chapters yet.</Text>}
        </GlassCard>
        <GlassCard title="Least-read books">
          {(analytics?.leastReadBooks ?? []).slice(0, 5).map((book: any) => <Text key={book.name} className="text-white/70 text-xs py-1">{book.name} · {book.chapters} chapters</Text>)}
          {!(analytics?.leastReadBooks ?? []).length && <Text className="text-white/40 text-xs">No completed chapters yet.</Text>}
        </GlassCard>
        <GlassCard title="Books not yet read">
          <Text className="text-white/70 text-xs leading-5">{(analytics?.neverRead ?? []).slice(0, 20).map((book: any) => book.name).join(' · ') || 'All books have at least one completed chapter.'}</Text>
        </GlassCard>
        <Text className="text-white/40 text-[10px] leading-4">A chapter counts only when you mark it as read. Verse totals are based on completed chapters, not verse-by-verse tracking.</Text>
      </ScrollView>
    </View>
  );
}
