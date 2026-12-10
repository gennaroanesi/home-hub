import { Stack } from "expo-router";
import { useEffect } from "react";
import { ShareIntentProvider } from "expo-share-intent";

import { configureAmplify } from "../lib/amplify";
// Defines the background location tasks: must load with the bundle, since
// iOS can start the app headless for a geofence event.
import { resumeTracking } from "../lib/location-tracking";
import { AppLockProvider } from "../lib/app-lock";
import { configureNotificationHandler } from "../lib/push";
import { ShareHandler } from "../components/ShareHandler";
import { NotificationTapHandler } from "../components/NotificationTapHandler";
import { UsageTracker } from "../components/UsageTracker";
import { OfflineTripSync } from "../components/OfflineTripSync";

export default function RootLayout() {
  // Amplify configure must run before any auth call, and the
  // notification handler must be set before any push lands. Doing it
  // here at the root means every screen can rely on both being ready.
  useEffect(() => {
    configureAmplify();
    configureNotificationHandler();
    // Location sharing: re-point the geofences and send a fresh position.
    void resumeTracking().catch(() => {});
  }, []);

  return (
    <ShareIntentProvider
      options={{
        // Don't wipe the shared file when iOS sends the app to inactive
        // — the AppLock Face ID prompt does exactly that, and without
        // this the share modal closes itself before the user can see it.
        resetOnBackground: false,
      }}
    >
      <AppLockProvider>
        <Stack screenOptions={{ headerShown: false }} />
        <ShareHandler />
        <NotificationTapHandler />
        <UsageTracker />
        <OfflineTripSync />
      </AppLockProvider>
    </ShareIntentProvider>
  );
}
