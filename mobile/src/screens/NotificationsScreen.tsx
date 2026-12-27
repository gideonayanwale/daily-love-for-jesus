import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NavBar } from '../components/NavBar';
import {
  mobileNotificationsApi,
  type MobileNotification,
} from '../lib/api-client';
import { supabase } from '../lib/supabase';

export function NotificationsScreen() {
  const navigation = useNavigation<any>();
  const [items, setItems] = useState<MobileNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const loadNotifications = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      const data = await mobileNotificationsApi.getList();
      setItems(data);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load notifications.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    void loadNotifications(true);
    const refreshInterval = setInterval(() => { void loadNotifications(false); }, 60_000);
    void supabase.auth.getUser().then(({ data }) => {
      if (cancelled || !data.user) return;
      channel = supabase
        .channel(`user-notifications:${data.user.id}`, { config: { private: true } })
        .on('broadcast', { event: 'notification_created' }, () => {
          void loadNotifications(false);
        })
        .subscribe();
    });
    return () => {
      cancelled = true;
      clearInterval(refreshInterval);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [loadNotifications]);

  const markRead = async (id: number) => {
    setBusyId(id);
    try {
      await mobileNotificationsApi.markRead(id);
      await loadNotifications(false);
    } catch (markError) {
      setError(markError instanceof Error ? markError.message : 'Could not update notification.');
    } finally {
      setBusyId(null);
    }
  };

  const markAllRead = async () => {
    setBusyId(-1);
    try {
      await mobileNotificationsApi.markAllRead();
      await loadNotifications(false);
    } catch (markError) {
      setError(markError instanceof Error ? markError.message : 'Could not update notifications.');
    } finally {
      setBusyId(null);
    }
  };

  const unreadCount = items.filter((item) => !item.isRead).length;

  return (
    <View className="flex-1 bg-slate-900">
      <NavBar title="Notifications" onBack={() => navigation.goBack()} />
      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 40 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefreshing(true); void loadNotifications(false); }}
            tintColor="#f59e0b"
          />
        }
      >
        <View className="mb-4 flex-row items-center justify-between">
          <View>
            <Text className="text-lg font-bold text-white">Your inbox</Text>
            <Text className="mt-1 text-xs text-white/50">{unreadCount} unread notifications</Text>
          </View>
          {unreadCount > 0 && (
            <TouchableOpacity
              onPress={() => void markAllRead()}
              disabled={busyId === -1}
              className="rounded-xl bg-amber-500/15 px-3 py-2"
            >
              <Text className="text-xs font-bold text-amber-300">
                {busyId === -1 ? 'Updating…' : 'Mark all read'}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {error ? (
          <Text className="mb-3 rounded-xl bg-rose-500/10 p-3 text-xs text-rose-300">{error}</Text>
        ) : null}

        {loading ? (
          <ActivityIndicator color="#f59e0b" className="py-12" />
        ) : items.length === 0 ? (
          <View className="rounded-2xl border border-white/10 bg-white/5 p-6">
            <Text className="text-center text-sm font-semibold text-white">No notifications yet</Text>
            <Text className="mt-2 text-center text-xs leading-5 text-white/50">
              Devotional updates, community messages and account notices will appear here.
            </Text>
          </View>
        ) : (
          <View className="space-y-3">
            {items.map((item) => (
              <TouchableOpacity
                key={item.id}
                activeOpacity={0.8}
                disabled={item.isRead || busyId === item.id}
                onPress={() => void markRead(item.id)}
                className={`rounded-2xl border p-4 ${item.isRead ? 'border-white/10 bg-white/5' : 'border-amber-500/40 bg-amber-500/10'}`}
              >
                <View className="flex-row items-start justify-between gap-3">
                  <View className="flex-1">
                    <Text className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                      {item.category.replace(/_/g, ' ')}
                    </Text>
                    <Text className="mt-1 text-sm font-bold text-white">{item.title}</Text>
                  </View>
                  {!item.isRead ? <View className="mt-1 h-2 w-2 rounded-full bg-amber-400" /> : null}
                </View>
                <Text className="mt-2 text-xs leading-5 text-white/75">{item.body}</Text>
                <Text className="mt-3 text-[10px] text-white/40">
                  {new Date(item.createdAt).toLocaleString()}
                  {busyId === item.id ? ' · Updating…' : ''}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}
