// Go to the Finance home, wherever the Finance tab's stack was left: a
// finance screen opened from Home, More or a shared link sits on top of the
// overview (initialRouteName in app/(tabs)/finance/_layout.tsx), so pop that
// stack back to it, then show the tab. `tabs` is the bottom-tab navigator.

import { StackActions } from "@react-navigation/native";

type TabsNav = {
  getState: () => { routes: Array<{ name: string; state?: { key?: string; index?: number } }> };
  dispatch: (action: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
  navigate: (name: string, params?: object) => void;
};

export function goFinanceHome(tabs: TabsNav): void {
  const finance = tabs.getState().routes.find((r) => r.name === "finance");
  const stack = finance?.state;
  if (stack?.key && (stack.index ?? 0) > 0) tabs.dispatch({ ...StackActions.popToTop(), target: stack.key });
  tabs.navigate("finance", { screen: "index" });
}
