import React, { useState, useEffect } from 'react';
import { useDatabaseRealtimeRefresh } from '../hooks/useDatabaseRealtimeRefresh';
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, TextInput } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import GlassCard from '../components/GlassCard';
import { NavBar } from '../components/NavBar';
import { PrimaryButton } from '../components/PrimaryButton';
import { Modal } from '../components/Modal';
import {
  mobileDevotionalsApi,
  mobileBibleApi,
  checkBackendConnection,
  MobileDevotional,
  MobileVerseOfTheDay,
  mobileNotificationsApi,
  MobileNotification,
} from '../lib/api-client';
import { supabase } from '../lib/supabase';

export function HomeScreen() {
  const navigation = useNavigation<any>();
  const [modalVisible, setModalVisible] = useState(false);
  const [healthStatus, setHealthStatus] = useState<any>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [isConnected, setIsConnected] = useState<boolean | null>(null);

  const [devotional, setDevotional] = useState<MobileDevotional | null>(null);
  const [verseOfDay, setVerseOfDay] = useState<MobileVerseOfTheDay | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [notifications, setNotifications] = useState<MobileNotification[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [canSendNotifications, setCanSendNotifications] = useState(false);
  const [notificationTitle, setNotificationTitle] = useState('');
  const [notificationBody, setNotificationBody] = useState('');
  const [sendingNotification, setSendingNotification] = useState(false);
  const [showNotificationComposer, setShowNotificationComposer] = useState(false);

  // Load live data from NestJS backend on mount
  useEffect(() => {
    loadHomeData();
  }, []);

  async function loadHomeData() {
    // Hydrate the home screen from the on-device database before attempting network work.
    const cachedDevotional = await mobileDevotionalsApi.getCachedToday();
    if (cachedDevotional) {
      setDevotional(cachedDevotional);
      setLoadingData(false);
    } else {
      setLoadingData(true);
    }

    try {
      // Backend health and public content refresh independently of the saved devotional.
      const [health, todayDev, randomVerse] = await Promise.all([
        checkBackendConnection(),
        mobileDevotionalsApi.getToday(),
        mobileBibleApi.getRandomVerse(),
      ]);
      setIsConnected(health.connected);
      setHealthStatus(health);
      setDevotional(todayDev ?? cachedDevotional);
      setVerseOfDay(randomVerse);
    } catch (err) {
      console.warn('[HomeScreen] Error refreshing live data; keeping local devotional:', err);
      setIsConnected(false);
    } finally {
      setLoadingData(false);
    }
  }

  useDatabaseRealtimeRefresh(loadHomeData);


  async function loadNotifications() {
    try {
      const summary = await mobileNotificationsApi.getSummary();
      setNotifications(summary.items);
      setUnreadNotifications(summary.unreadCount);
      setCanSendNotifications(summary.canSend);
    } catch {
      // Notifications should not block the home screen while signed out or offline.
    }
  }

  async function markNotificationRead(id: number) {
    try {
      await mobileNotificationsApi.markDashboardRead(id);
      await loadNotifications();
    } catch (err) {
      console.warn('[HomeScreen] Could not mark notification as read:', err);
    }
  }

  async function sendNotification() {
    if (!notificationTitle.trim() || !notificationBody.trim() || sendingNotification) return;
    setSendingNotification(true);
    try {
      await mobileNotificationsApi.broadcast(notificationTitle.trim(), notificationBody.trim());
      setNotificationTitle('');
      setNotificationBody('');
      setShowNotificationComposer(false);
      await loadNotifications();
    } catch (err) {
      console.warn('[HomeScreen] Could not send announcement:', err);
    } finally {
      setSendingNotification(false);
    }
  }

  useEffect(() => {
    let mounted = true;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    const refresh = async () => {
      try {
        const summary = await mobileNotificationsApi.getSummary();
        if (!mounted) return;
        setNotifications(summary.items);
        setUnreadNotifications(summary.unreadCount);
        setCanSendNotifications(summary.canSend);
      } catch {
        // Keep the dashboard usable if the account service is temporarily unavailable.
      }
    };
    const subscribe = () => {
      if (!mounted || channel || !process.env.EXPO_PUBLIC_SUPABASE_URL) return;
      channel = supabase.channel('notifications:all', { config: { private: true } })
        .on('broadcast', { event: 'notification_created' }, () => { void refresh(); })
        .subscribe();
    };
    const unsubscribe = () => {
      if (!channel) return;
      void supabase.removeChannel(channel);
      channel = null;
    };
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) {
        subscribe();
        void refresh();
      } else {
        unsubscribe();
      }
    });
    void supabase.auth.getSession().then(({ data }) => {
      if (data.session) {
        subscribe();
        void refresh();
      }
    });
    return () => {
      mounted = false;
      authListener.subscription.unsubscribe();
      unsubscribe();
    };
  }, []);

  async function testBackend() {
    setCheckingHealth(true);
    const res = await checkBackendConnection();
    setHealthStatus(res);
    setIsConnected(res.connected);
    setCheckingHealth(false);
    setModalVisible(true);
  }

  return (
    <View className="flex-1 bg-slate-900">
      <NavBar title="Daily Love For Jesus" />
      <ScrollView className="flex-1 p-4" contentContainerStyle={{ paddingBottom: 40 }}>
        
        {/* Backend Connectivity Status Bar */}
        <View className="flex-row items-center justify-between bg-white/5 border border-white/10 rounded-xl px-4 py-2.5 mb-4">
          <View className="flex-row items-center gap-2">
            <View
              className={`w-2.5 h-2.5 rounded-full ${
                isConnected === true
                  ? 'bg-emerald-400'
                  : isConnected === false
                  ? 'bg-rose-400'
                  : 'bg-amber-400'
              }`}
            />
            <Text className="text-xs text-white/80 font-medium">
              Backend:{' '}
              <Text className="text-white font-semibold">
                {isConnected === true
                  ? 'Connected (NestJS)'
                  : isConnected === false
                  ? 'Offline / Offline Mode'
                  : 'Checking...'}
              </Text>
            </Text>
          </View>
          <TouchableOpacity onPress={testBackend}>
            <Text className="text-xs text-amber-400 font-semibold underline">
              {checkingHealth ? 'Testing...' : 'Diagnostic'}
            </Text>
          </TouchableOpacity>
        </View>


        <GlassCard title={`Notifications${unreadNotifications ? ` · ${unreadNotifications} new` : ''}`} subtitle="Updates from the ministry">
          {notifications.length === 0 ? (
            <Text className="text-xs text-white/60">You are all caught up. New announcements will appear here.</Text>
          ) : notifications.slice(0, 5).map((item) => (
            <TouchableOpacity key={item.id} onPress={() => !item.isRead && markNotificationRead(item.id)} className={`mb-2 rounded-xl border p-3 ${item.isRead ? 'border-white/10 bg-white/5' : 'border-amber-400/30 bg-amber-500/10'}`}>
              <View className="flex-row items-center justify-between">
                <Text className="flex-1 text-sm font-semibold text-white">{item.title}</Text>
                {!item.isRead && <View className="ml-2 h-2 w-2 rounded-full bg-amber-400" />}
              </View>
              <Text className="mt-1 text-xs leading-5 text-white/70">{item.body}</Text>
              <Text className="mt-2 text-[10px] text-white/40">{new Date(item.createdAt).toLocaleString()}</Text>
            </TouchableOpacity>
          ))}
          {canSendNotifications && (
            <View className="mt-2 border-t border-white/10 pt-3">
              <TouchableOpacity onPress={() => setShowNotificationComposer((value) => !value)} className="self-start rounded-lg bg-amber-500/15 px-3 py-2">
                <Text className="text-xs font-bold text-amber-300">{showNotificationComposer ? 'Close composer' : 'Send an announcement'}</Text>
              </TouchableOpacity>
              {showNotificationComposer && (
                <View className="mt-3 gap-2">
                  <TextInput value={notificationTitle} onChangeText={setNotificationTitle} placeholder="Announcement title" placeholderTextColor="#a1a1aa" maxLength={160} className="rounded-xl border border-white/15 bg-black/20 px-3 py-2.5 text-sm text-white" />
                  <TextInput value={notificationBody} onChangeText={setNotificationBody} placeholder="Write a message for all members…" placeholderTextColor="#a1a1aa" multiline maxLength={3000} className="min-h-20 rounded-xl border border-white/15 bg-black/20 px-3 py-2.5 text-sm text-white" />
                  <TouchableOpacity disabled={!notificationTitle.trim() || !notificationBody.trim() || sendingNotification} onPress={sendNotification} className="items-center rounded-xl bg-amber-500 px-4 py-3 disabled:opacity-50">
                    <Text className="text-xs font-bold text-slate-950">{sendingNotification ? 'Sending…' : 'Send to everyone'}</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          )}
        </GlassCard>

        {/* Verse of the Day Card */}
        {verseOfDay && (
          <TouchableOpacity
            activeOpacity={0.9}
            onPress={() => navigation.navigate('Bible')}
            className="mb-4 bg-gradient-to-br from-amber-600 to-amber-700 rounded-2xl p-5 border border-amber-400/30 shadow-lg"
          >
            <View className="flex-row items-center justify-between mb-2">
              <Text className="text-xs font-bold uppercase tracking-wider text-amber-200">
                Verse of the Day
              </Text>
              <Text className="text-xs font-bold text-amber-200">
                {verseOfDay.translation}
              </Text>
            </View>
            <Text className="text-base font-serif italic text-white leading-relaxed mb-3">
              "{verseOfDay.text}"
            </Text>
            <Text className="text-xs font-bold text-amber-100">
              {verseOfDay.bookName} {verseOfDay.chapter}:{verseOfDay.verse}
            </Text>
          </TouchableOpacity>
        )}

        {/* Today's Devotional Card */}
        <GlassCard
          title={devotional ? devotional.title : "Today's Devotional"}
          subtitle={
            devotional?.scripture
              ? devotional.scripture
              : 'Daily spiritual guidance and prayer'
          }
        >
          {loadingData ? (
            <ActivityIndicator size="small" color="#f59e0b" className="py-4" />
          ) : devotional ? (
            <View>
              <Text
                numberOfLines={3}
                className="text-sm text-white/80 leading-relaxed mb-4"
              >
                {devotional.body}
              </Text>
              <PrimaryButton
                title="Read Devotional"
                onPress={() => navigation.navigate('Devotionals')}
              />
            </View>
          ) : (
            <View>
              <Text className="text-sm text-white/70 mb-3">
                No devotional published for today yet. Check past devotionals.
              </Text>
              <PrimaryButton
                title="Open Devotionals"
                onPress={() => navigation.navigate('Devotionals')}
              />
            </View>
          )}
        </GlassCard>

        {/* Quick Access Grid */}
        <View className="mt-2 space-y-3">
          <GlassCard title="Holy Bible" subtitle="50+ translations & audio narration">
            <PrimaryButton
              title="Open Bible Reader"
              onPress={() => navigation.navigate('Bible')}
            />
          </GlassCard>

          <GlassCard title="Hymns Catalog" subtitle="Sacred hymns, sheet music & lyrics">
            <PrimaryButton
              title="Browse Hymns"
              onPress={() => navigation.navigate('Hymns')}
            />
          </GlassCard>

          <GlassCard title="Reading Journey" subtitle="Personal Bible plans, progress and reading streaks">
            <PrimaryButton title="Open Reading Journey" onPress={() => navigation.navigate('ReadingJourney')} />
          </GlassCard>
          <GlassCard title="The Gathering" subtitle="Anonymous suggestions and community discussions">
            <PrimaryButton title="Open The Gathering" onPress={() => navigation.navigate('TheGathering')} />
          </GlassCard>
          <GlassCard title="Sunday School & Fellowship" subtitle="Class attendance, rosters & announcements">
            <PrimaryButton
              title="Open Community"
              onPress={() => navigation.navigate('Community')}
            />
          </GlassCard>

          <GlassCard title="Personal Notifications" subtitle="Devotional updates, messages & account notices">
            <PrimaryButton
              title="Open Notifications"
              onPress={() => navigation.navigate('Notifications')}
            />
          </GlassCard>
        </View>
      </ScrollView>

      {/* Backend Diagnostic Modal */}
      <Modal
        visible={modalVisible}
        title="NestJS Backend Diagnostics"
        onClose={() => setModalVisible(false)}
      >
        <View className="space-y-3">
          <Text className="text-sm text-white/80">
            Target URL: <Text className="font-mono text-amber-300">{healthStatus?.url}</Text>
          </Text>
          <Text className="text-sm text-white/80">
            Status: <Text className="font-semibold text-emerald-300">{healthStatus?.statusText}</Text>
          </Text>
          {healthStatus?.details && (
            <View className="bg-black/30 p-3 rounded-xl mt-2">
              <Text className="text-xs font-mono text-white/70">
                {JSON.stringify(healthStatus.details, null, 2)}
              </Text>
            </View>
          )}
          <TouchableOpacity
            onPress={loadHomeData}
            className="mt-3 bg-amber-500 py-2.5 rounded-xl items-center"
          >
            <Text className="text-slate-950 font-bold text-xs">Refresh Live Data</Text>
          </TouchableOpacity>
        </View>
      </Modal>
    </View>
  );
}
