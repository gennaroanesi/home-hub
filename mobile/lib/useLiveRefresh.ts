// Phone side of live updates (lib/live-refresh.ts): while the screen is in
// view, reload its data when another person / device changes one of
// `models`, and when the app comes back to the foreground (iOS closes the
// socket in the background, so changes made meanwhile were missed).
import { useCallback, useRef } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { debounced, subscribeModels } from "../../lib/live-refresh";
import { getClient } from "./amplify";

export function useLiveRefresh(models: readonly string[], reload: () => unknown, opts: { enabled?: boolean; debounceMs?: number } = {}): void {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const enabled = opts.enabled ?? true;
  const key = models.join(",");
  const debounceMs = opts.debounceMs ?? 700;

  useFocusEffect(
    useCallback(() => {
      if (!enabled) return;
      const run = debounced(() => void reloadRef.current(), debounceMs);
      let stop = subscribeModels(getClient(), key.split(","), () => run.call());
      let state = AppState.currentState;
      const sub = AppState.addEventListener("change", (next) => {
        if (state !== "active" && next === "active") {
          // Fresh sockets: the old ones may have been closed while away.
          stop();
          stop = subscribeModels(getClient(), key.split(","), () => run.call());
          run.call();
        }
        state = next;
      });
      return () => {
        sub.remove();
        run.cancel();
        stop();
      };
    }, [key, enabled, debounceMs]),
  );
}
