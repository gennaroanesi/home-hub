// A screen opened from a link with ?key=<id> (lib/deep-link.ts): once
// `ready`, hand the id to `onLink` (open that row's detail), once per id,
// then drop it from the route so going back and forth doesn't reopen it.

import { useEffect, useRef } from "react";
import { router, useLocalSearchParams } from "expo-router";

export function useLinkParam(key: string, ready: boolean, onLink: (id: string) => void) {
  const params = useLocalSearchParams() as Record<string, string | string[] | undefined>;
  const raw = params[key];
  const id = Array.isArray(raw) ? raw[0] : raw;
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !id || handled.current === id) return;
    handled.current = id;
    onLink(id);
    router.setParams({ [key]: undefined });
  }, [ready, id]); // eslint-disable-line react-hooks/exhaustive-deps
}
