// Phone navigation rules shared by the tabs (Finance and More each keep a
// stack of screens):
//
// - Every stack keeps its home underneath (initialRouteName in the tab's
//   _layout.tsx), so a screen opened from another tab, a notification or a
//   shared link still has somewhere to go back to.
// - The Finance and More tabs always land on their home (`goTabHome`),
//   wherever that tab's stack was left.
// - A screen's Back goes to the screen under it, except when that's only the
//   tab's home because the screen was opened from outside: then to its list
//   (`useBack`), e.g. a trip from a notification goes back to Trips.

import { StackActions, useNavigation } from "@react-navigation/native";
import { router } from "expo-router";
import { useCallback } from "react";

type TabsNav = {
  getState: () => { routes: Array<{ name: string; state?: { key?: string; index?: number } }> };
  dispatch: (action: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
  navigate: (name: string, params?: object) => void;
};

/** Pop a tab's stack back to its home and show the tab. `tabs` is the bottom-tab navigator. */
export function goTabHome(tabs: TabsNav, tab: "finance" | "more"): void {
  const route = tabs.getState().routes.find((r) => r.name === tab);
  const stack = route?.state;
  if (stack?.key && (stack.index ?? 0) > 0) tabs.dispatch({ ...StackActions.popToTop(), target: stack.key });
  tabs.navigate(tab, { screen: "index" });
}

export const goFinanceHome = (tabs: TabsNav) => goTabHome(tabs, "finance");

type StackState = { index: number; routes: Array<{ name: string }> };

/**
 * Where Back goes from a screen whose natural parent is `parent` (a path,
 * "/more/trips"): the screen under it when there is a real one, else
 * `parent` in its place (the screen was opened straight from outside, with
 * only the tab's home, or nothing, underneath).
 */
export function backTarget(state: StackState | undefined, parent: string): "back" | "parent" {
  const below = state && state.index > 0 ? state.routes[state.index - 1] : undefined;
  return below && below.name !== "index" ? "back" : "parent";
}

/** Back for a screen with a natural parent list (see backTarget). */
export function useBack(parent: string): () => void {
  const navigation = useNavigation();
  return useCallback(() => {
    if (backTarget(navigation.getState() as StackState | undefined, parent) === "back") navigation.goBack();
    else router.replace(parent as never);
  }, [navigation, parent]);
}
