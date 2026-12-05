// Stack inside the Finance tab: overview, then transactions, budget,
// scheduled, goals, accounts and net worth pushed on top with the tab
// bar still showing.

import { Stack } from "expo-router";

// A finance screen opened from elsewhere (Home, More, a shared link) still
// has the overview underneath it, so Back and the Finance tab reach it.
export const unstable_settings = { initialRouteName: "index" };

export default function FinanceLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
