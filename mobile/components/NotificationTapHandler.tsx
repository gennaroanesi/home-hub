// Tapping a phone notification opens its screen: a reminder's push carries
// `data.url`, a Home Hub web link (reminderLink in lib/reminders.ts), which
// goes through the same mapping as Universal Links (lib/deep-link.ts). Works
// when the tap launches the app too (useLastNotificationResponse keeps the
// launching tap until the navigator is ready).

import { useEffect, useRef } from "react";
import * as Notifications from "expo-notifications";
import { router, useRootNavigationState } from "expo-router";

import { appPathForIncomingUrl } from "../../lib/deep-link";

export function NotificationTapHandler() {
  const response = Notifications.useLastNotificationResponse();
  const nav = useRootNavigationState();
  const handled = useRef(new Set<string>());

  useEffect(() => {
    if (!response || !nav?.key) return;
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = response.notification.request.identifier;
    if (handled.current.has(id)) return;
    handled.current.add(id);
    const url = (response.notification.request.content.data as { url?: unknown } | undefined)?.url;
    if (typeof url !== "string" || !url) return;
    const path = appPathForIncomingUrl(url);
    if (path && path !== "/") router.push(path as never);
  }, [response, nav?.key]);

  return null;
}
