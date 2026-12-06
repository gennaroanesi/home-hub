// Stack inside the More tab. Lets us push screens like /reminders
// while keeping the bottom tab bar visible — routes that lived at
// the root /reminders previously would hide the tabbar because they
// stacked on top of the entire (tabs) layout.

import { Stack } from "expo-router";

// A More screen opened from elsewhere (a notification, a shared link,
// another tab) still has the menu underneath, so Back and the More tab
// reach it (lib/tab-home.ts).
export const unstable_settings = { initialRouteName: "index" };

export default function MoreLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
