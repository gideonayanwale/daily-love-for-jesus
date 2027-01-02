import React from 'react'
import { NavigationContainer } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { HomeScreen } from '../screens/HomeScreen'
import { BibleScreen } from '../screens/BibleScreen'
import { HymnsScreen } from '../screens/HymnsScreen'
import { DevotionalsScreen } from '../screens/DevotionalsScreen'
import { CommunityScreen } from '../screens/CommunityScreen'
import { AuthScreen } from '../screens/AuthScreen'
import { NotificationsScreen } from '../screens/NotificationsScreen'
import { TheGatheringScreen } from '../screens/TheGatheringScreen'
import { ReadingJourneyScreen } from '../screens/ReadingJourneyScreen'
import { PersonalStudyScreen } from '../screens/PersonalStudyScreen'
import { recordMobileActivity } from '../lib/activitySync'

const Stack = createNativeStackNavigator()

export function AppNavigator() {
  return (
    <NavigationContainer
      onStateChange={(state) => {
        let route: any = state?.routes?.[state.index ?? 0];
        while (route?.state?.routes?.length) {
          route = route.state.routes[route.state.index ?? 0];
        }
        if (route?.name) void recordMobileActivity('navigation.screen_changed', { screen: route.name });
      }}
    >
      <Stack.Navigator id="RootStack" screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Auth" component={AuthScreen} />
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="Bible" component={BibleScreen} />
        <Stack.Screen name="Hymns" component={HymnsScreen} />
        <Stack.Screen name="Devotionals" component={DevotionalsScreen} />
        <Stack.Screen name="Community" component={CommunityScreen} />
        <Stack.Screen name="Notifications" component={NotificationsScreen} />
        <Stack.Screen name="TheGathering" component={TheGatheringScreen} />
        <Stack.Screen name="ReadingJourney" component={ReadingJourneyScreen} />
        <Stack.Screen name="PersonalStudy" component={PersonalStudyScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  )
}
