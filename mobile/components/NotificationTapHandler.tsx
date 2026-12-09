// Tapping a phone notification opens its screen. Every push carries
// `data.url`, a Home Hub web link (`ExpoPushMessage` in lib/expo-push.ts
// requires one: reminders' reminderLink in lib/reminders.ts, camera events'
// /cameras?event=), which goes through the same mapping as Universal Links
// (lib/deep-link.ts).
//
// When the tap launches the app, the sign-in gate (app/index.tsx) is still
// on screen and redirects to the tabs once the session is read: a screen
// pushed before then is thrown away (the notification "opened Today"). So
// the link waits until the app shows its tabs, i.e. is signed
// in, and is opened once.

import { useEffect, useRef } from "react";
import * as Notifications from "expo-notifications";
import { router, useRootNavigationState, useSegments } from "expo-router";

import { notificationTapPath } from "../../lib/deep-link";

export function NotificationTapHandler() {
  const response = Notifications.useLastNotificationResponse();
  const nav = useRootNavigationState();
  const segments = useSegments();
  const handled = useRef(new Set<string>());

  const inTabs = !!nav?.key && segments[0] === "(tabs)";

  useEffect(() => {
    if (!response || !inTabs) return;
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = response.notification.request.identifier;
    if (handled.current.has(id)) return;
    handled.current.add(id);
    const path = notificationTapPath(response.notification.request.content.data);
    // Let the gate's redirect into the tabs settle before stacking on it.
    if (path) setTimeout(() => router.push(path as never), 0);
  }, [response, inTabs]);

  return null;
}
