// Web side of live updates (lib/live-refresh.ts): reload the page's data
// when another person / device changes one of `models`, and when the tab
// comes back after a while (a sleeping laptop's socket can miss changes).
import { useEffect, useRef } from "react";
import { debounced, subscribeModels, type LiveClient } from "@/lib/live-refresh";

const RESUME_AFTER_MS = 30_000;

export function useLiveRefresh(
  client: LiveClient,
  models: readonly string[],
  reload: () => unknown,
  opts: { enabled?: boolean; debounceMs?: number } = {},
): void {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const enabled = opts.enabled ?? true;
  const key = models.join(",");

  useEffect(() => {
    if (!enabled) return;
    const run = debounced(() => void reloadRef.current(), opts.debounceMs ?? 700);
    const stop = subscribeModels(client, key.split(","), () => run.call());
    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hiddenAt != null) {
        if (Date.now() - hiddenAt > RESUME_AFTER_MS) run.call();
        hiddenAt = null;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      run.cancel();
      stop();
    };
  }, [client, key, enabled, opts.debounceMs]);
}
