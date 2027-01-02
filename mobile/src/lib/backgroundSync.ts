import * as BackgroundFetch from 'expo-background-fetch';
import * as TaskManager from 'expo-task-manager';
import { NetInfoStateType } from '@react-native-community/netinfo';
import NetInfo from '@react-native-community/netinfo';
import { syncPendingMobileActivities } from './activitySync';
import { ReadingTrackerService } from './readingTracker';
import { syncPersonalStudyOutbox } from './personalStudyStorage';
import { syncGatheringOutbox } from './gatheringStorage';
import { syncReadingJourneyOutbox } from './readingJourneyStorage';
import { syncDashboardNotificationReads } from './dashboardNotificationStorage';

export const MOBILE_BACKGROUND_SYNC_TASK = 'daily-love-mobile-background-sync';

if (!TaskManager.isTaskDefined(MOBILE_BACKGROUND_SYNC_TASK)) {
  TaskManager.defineTask(MOBILE_BACKGROUND_SYNC_TASK, async ({ error }) => {
    if (error) return BackgroundFetch.BackgroundFetchResult.Failed;
    try {
      const network = await NetInfo.fetch();
      if (network.type === NetInfoStateType.none || !network.isConnected || network.isInternetReachable === false) {
        return BackgroundFetch.BackgroundFetchResult.NoData;
      }
      const [activities, readingLogs, study, gathering, journey, dashboardNotifications] = await Promise.all([
        syncPendingMobileActivities(),
        ReadingTrackerService.syncQueue(),
        syncPersonalStudyOutbox(),
        syncGatheringOutbox(),
        syncReadingJourneyOutbox(),
        syncDashboardNotificationReads(),
      ]);
      return activities.synced + readingLogs.synced + study.synced + gathering.synced + journey.synced + dashboardNotifications.synced > 0
        ? BackgroundFetch.BackgroundFetchResult.NewData
        : BackgroundFetch.BackgroundFetchResult.NoData;
    } catch {
      return BackgroundFetch.BackgroundFetchResult.Failed;
    }
  });
}

/**
 * OS-managed sync is opportunistic (typically 15+ minutes, subject to battery,
 * background permissions and OS scheduling). App-foreground/reconnect sync is
 * the primary prompt path.
 */
export async function registerMobileBackgroundSync(): Promise<boolean> {
  try {
    const status = await BackgroundFetch.getStatusAsync();
    if (status !== BackgroundFetch.BackgroundFetchStatus.Available) return false;
    const registered = await TaskManager.isTaskRegisteredAsync(MOBILE_BACKGROUND_SYNC_TASK);
    if (!registered) {
      await BackgroundFetch.registerTaskAsync(MOBILE_BACKGROUND_SYNC_TASK, {
        minimumInterval: 15 * 60,
        stopOnTerminate: false,
        startOnBoot: true,
      });
    }
    return true;
  } catch (error) {
    console.warn('[mobile-background-sync] Background sync unavailable:', error);
    return false;
  }
}
