import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native';
import { AppNavigator } from './src/navigation/AppNavigator';
import { ReadingTrackerService } from './src/lib/readingTracker';
import { MobileRealtimeService } from './src/lib/realtime';
import { startMobileActivitySync, stopMobileActivitySync } from './src/lib/activitySync';
import { registerMobileBackgroundSync } from './src/lib/backgroundSync';
import { startPersonalStudyAutoSync, stopPersonalStudyAutoSync } from './src/lib/personalStudyStorage';
import { startGatheringAutoSync, stopGatheringAutoSync } from './src/lib/gatheringStorage';
import { startReadingJourneyAutoSync, stopReadingJourneyAutoSync } from './src/lib/readingJourneyStorage';
import { startDashboardNotificationAutoSync, stopDashboardNotificationAutoSync } from './src/lib/dashboardNotificationStorage';

export default function App() {
  useEffect(() => {
    ReadingTrackerService.startAutoSync();
    MobileRealtimeService.start();
    startMobileActivitySync();
    startPersonalStudyAutoSync();
    startGatheringAutoSync();
    startReadingJourneyAutoSync();
    startDashboardNotificationAutoSync();
    void registerMobileBackgroundSync();

    return () => {
      ReadingTrackerService.stopAutoSync();
      MobileRealtimeService.stop();
      stopMobileActivitySync();
      stopPersonalStudyAutoSync();
      stopGatheringAutoSync();
      stopReadingJourneyAutoSync();
      stopDashboardNotificationAutoSync();
    };
  }, []);

  return (
    <SafeAreaView className="flex-1 bg-slate-900">
      <AppNavigator />
      <StatusBar style="auto" />
    </SafeAreaView>
  );
}
