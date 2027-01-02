import React, { useEffect } from 'react'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaView } from 'react-native'
import { AppNavigator } from './src/navigation/AppNavigator'
import { ReadingTrackerService } from './src/lib/readingTracker'
import { MobileRealtimeService } from './src/lib/realtime'

export default function App() {
  useEffect(() => {
    ReadingTrackerService.startAutoSync();
    MobileRealtimeService.start();
    return () => {
      ReadingTrackerService.stopAutoSync();
      MobileRealtimeService.stop();
    };
  }, []);

  return (
    <SafeAreaView className="flex-1 bg-slate-900">
      <AppNavigator />
      <StatusBar style="auto" />
    </SafeAreaView>
  )
}
