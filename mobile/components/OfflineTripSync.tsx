// Keeps trips saved for offline use up to date (lib/trip-offline.ts), while
// the app is signed in and online: on start, when it comes back to the
// foreground and when the connection returns, at most every 10 minutes:
//   1. sends checklist ticks made offline;
//   2. deletes saved trips that ended (packExpired);
//   3. refreshes saved trips older than an hour, without Duo (sensitive
//      documents already saved are kept);
//   4. saves the person's trips starting within two days (shouldAutoSave),
//      with the travel documents that need no Duo.

import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useSegments } from "expo-router";

import { getClient } from "../lib/amplify";
import { resolveCurrentPerson } from "../lib/current-person";
import { useOnline } from "../lib/use-online";
import { flushOfflineTicks, listOfflinePacks, listTripDocuments, removeOfflinePack, saveTripOffline } from "../lib/trip-offline";
import { listAllPages } from "../../lib/list-all";
import { needsRefresh, packExpired, shouldAutoSave, tripDocumentChoices } from "../../lib/trip-offline";

const MIN_GAP_MS = 10 * 60 * 1000;

function localToday(): string {
  return new Date().toLocaleDateString("en-CA");
}

export async function syncOfflineTrips(): Promise<void> {
  await flushOfflineTicks();
  const today = localToday();
  const packs = await listOfflinePacks();
  for (const p of packs) {
    if (packExpired(p, today)) await removeOfflinePack(p.tripId);
  }
  const kept = packs.filter((p) => !packExpired(p, today));
  for (const p of kept) {
    if (!needsRefresh(p)) continue;
    await saveTripOffline(p.tripId, { documentIds: p.documentIds, askDuo: false, auto: p.auto }).catch(() => {});
  }

  const saved = new Set(kept.map((p) => p.tripId));
  const [{ person }, trips] = await Promise.all([resolveCurrentPerson(), listAllPages<any>(getClient().models.homeTrip)]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const upcoming = trips.filter((t) => !saved.has(t.id) && shouldAutoSave(t, today, person?.id ?? null));
  if (upcoming.length === 0) return;
  const docs = await listTripDocuments();
  for (const t of upcoming) {
    const { picked } = tripDocumentChoices(docs, t);
    await saveTripOffline(t.id, { documentIds: picked, askDuo: false, auto: true }).catch(() => {});
  }
}

export function OfflineTripSync() {
  const segments = useSegments();
  const signedIn = segments[0] === "(tabs)";
  const online = useOnline();
  const last = useRef(0);
  const running = useRef(false);

  useEffect(() => {
    if (!signedIn || !online) return;
    const run = () => {
      if (running.current) return;
      if (Date.now() - last.current < MIN_GAP_MS) {
        // Too soon for a full refresh, but ticks made offline go right away.
        void flushOfflineTicks().catch(() => {});
        return;
      }
      running.current = true;
      last.current = Date.now();
      syncOfflineTrips()
        .catch(() => {})
        .finally(() => (running.current = false));
    };
    run();
    const sub = AppState.addEventListener("change", (s) => s === "active" && run());
    return () => sub.remove();
  }, [signedIn, online]);

  return null;
}
