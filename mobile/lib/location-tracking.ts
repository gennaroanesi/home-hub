// Location sharing on the phone (docs/location.md). iOS watches the
// household's places as geofences (up to 20, the closest; that costs no
// battery) and the app also asks for positions: occasional rough ones, or,
// for someone keeping a trail, GPS fixes every ~50 m while away from a saved
// place, never paused so iOS keeps the app running (`startPositionUpdates`). Both wake the app
// in the background, even when it was closed, and go to the server through
// report_location, which decides arrivals and departures (lib/location.ts).
// Crossings that couldn't be sent wait in AsyncStorage for the next report.
//
// expo-location / expo-task-manager are native modules: builds made before
// they were added don't have them, so every entry point checks
// `locationSupported()` first (the JS can arrive on an old build by OTA).
//
// The tasks must be defined when the JS bundle loads, before any screen
// mounts (iOS starts the app headless for a geofence event): app/_layout.tsx
// imports this file at the top.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import type * as LocationNS from "expo-location";
import type * as TaskManagerNS from "expo-task-manager";

import * as Updates from "expo-updates";
import { callOp } from "./ops";
import { placesToWatch, placeRadius } from "../../lib/location";

// expo-battery arrived after the location build: builds without it log no battery level.
let Battery: any = null;
try {
  Battery = require("expo-battery");
} catch {
  Battery = null;
}

let Location: typeof LocationNS | null = null;
let TaskManager: typeof TaskManagerNS | null = null;
try {
  Location = require("expo-location");
  TaskManager = require("expo-task-manager");
} catch {
  Location = null;
  TaskManager = null;
}

export const GEOFENCE_TASK = "home-hub-geofence";
export const POSITION_TASK = "home-hub-position";

const PENDING_KEY = "location.pendingCrossings";
const LAST_SENT_KEY = "location.lastSent";
const ENABLED_KEY = "location.enabled";
/** The trail kept on the server, in days, as the last report said (0 = don't collect). */
const TRAIL_DAYS_KEY = "location.trailDays";
/** Positions waiting to go up as the trail. */
const TRAIL_KEY = "location.trail";
/** The saved place the phone is at ("" = none / moving), from the last report or geofence crossing. */
const AT_PLACE_KEY = "location.atPlace";
/** The settings the position updates last ran with (see positionMode). */
const MODE_KEY = "location.positionMode";
/** Fixes iOS handed the app since the last report (for the battery log). */
const FIXES_KEY = "location.fixes";
const MAX_TRAIL_BUFFER = 1000;
/** Positions are sent at most this often, unless the phone moved far. */
const SEND_EVERY_MS = 5 * 60 * 1000;
const SEND_AFTER_METERS = 1000;

type Crossing = { placeId: string; kind: "ENTER" | "EXIT"; at: string };
type Pos = { latitude: number; longitude: number; accuracy: number | null; at: string };

export function locationSupported(): boolean {
  return !!Location && !!TaskManager;
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const v = await AsyncStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

function posOf(loc: LocationNS.LocationObject): Pos {
  return {
    latitude: loc.coords.latitude,
    longitude: loc.coords.longitude,
    accuracy: loc.coords.accuracy ?? null,
    at: new Date(loc.timestamp).toISOString(),
  };
}

function metersBetween(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

type PositionMode = "rough" | "place" | "moving";

/** How positions are collected: no trail = rough; with a trail, light at a saved place and GPS when away. */
async function positionMode(): Promise<PositionMode> {
  const trail = Number((await AsyncStorage.getItem(TRAIL_DAYS_KEY)) ?? 0) > 0;
  if (!trail) return "rough";
  return (await AsyncStorage.getItem(AT_PLACE_KEY)) ? "place" : "moving";
}

/**
 * Starts the position updates, or changes their settings on the running ones
 * (iOS keeps the same session: expo-location only updates its options).
 *
 * iOS keeps the app running in the background only for updates started while
 * the app was open, and only as long as they're never paused: updates started
 * from a background wake (leaving a place) last about 10 seconds, which drew a
 * drive as a few points every 5 minutes. So with a trail they never pause;
 * at a saved place they drop to rough positions every 100 m (little battery),
 * and once away GPS fixes every 50 m. Without a trail: occasional rough
 * positions that iOS may pause, which is all "where is" needs.
 * Runs on app open (`force`, restarts anything paused) and whenever the mode changes.
 */
async function startPositionUpdates(force = true): Promise<void> {
  if (!Location) return;
  const mode = await positionMode();
  if (!force && (await AsyncStorage.getItem(MODE_KEY)) === mode && (await Location.hasStartedLocationUpdatesAsync(POSITION_TASK).catch(() => false))) return;
  const L = Location;
  const options: LocationNS.LocationTaskOptions = {
    rough: {
      accuracy: L.Accuracy.Balanced,
      distanceInterval: 250,
      deferredUpdatesInterval: 60 * 1000,
      pausesUpdatesAutomatically: true,
      activityType: L.ActivityType.Other,
      showsBackgroundLocationIndicator: false,
    },
    place: {
      accuracy: L.Accuracy.Balanced,
      distanceInterval: 100,
      deferredUpdatesInterval: 60 * 1000,
      pausesUpdatesAutomatically: false,
      activityType: L.ActivityType.Other,
      showsBackgroundLocationIndicator: false,
    },
    // The blue location pill while away: iOS keeps delivering background
    // fixes to an app showing it even when it treats the permission as While
    // Using (without it, a drive stopped ~10 s after the app left the screen).
    moving: {
      accuracy: L.Accuracy.High,
      distanceInterval: 50,
      deferredUpdatesInterval: 60 * 1000,
      pausesUpdatesAutomatically: false,
      activityType: L.ActivityType.Other,
      showsBackgroundLocationIndicator: true,
    },
  }[mode];
  await L.startLocationUpdatesAsync(POSITION_TASK, options);
  await AsyncStorage.setItem(MODE_KEY, mode);
}

/** Records whether the phone is at a saved place; switches the position settings when that changes. */
async function setAtPlace(placeId: string | null): Promise<void> {
  const before = (await AsyncStorage.getItem(AT_PLACE_KEY)) ?? "";
  if (before === (placeId ?? "")) return;
  await AsyncStorage.setItem(AT_PLACE_KEY, placeId ?? "");
  if ((await AsyncStorage.getItem(ENABLED_KEY)) === "1") await startPositionUpdates(false).catch(() => {});
}

let sending: Promise<void> | null = null;

/** Holds positions for the trail until the next report (only while a trail is kept). */
async function bufferTrail(points: Pos[]): Promise<void> {
  if (!points.length || Number((await AsyncStorage.getItem(TRAIL_DAYS_KEY)) ?? 0) <= 0) return;
  const held = await readJson<Pos[]>(TRAIL_KEY, []);
  await AsyncStorage.setItem(TRAIL_KEY, JSON.stringify([...held, ...points].slice(-MAX_TRAIL_BUFFER)));
}

type Trigger = "position" | "geofence" | "open" | "start";

/** Battery and collection settings for the battery log (get_location_log). Never throws. */
async function diagnostics(trigger: Trigger, fixes: number) {
  let batteryLevel: number | null = null;
  let batteryState: string | null = null;
  let lowPowerMode: boolean | null = null;
  if (Battery) {
    try {
      const [level, state, low] = await Promise.all([Battery.getBatteryLevelAsync(), Battery.getBatteryStateAsync(), Battery.isLowPowerModeEnabledAsync()]);
      batteryLevel = typeof level === "number" && level >= 0 ? level : null;
      batteryState = ({ 1: "unplugged", 2: "charging", 3: "full" } as Record<number, string>)[state] ?? "unknown";
      lowPowerMode = !!low;
    } catch {
      /* not on this build */
    }
  }
  const mode = (await AsyncStorage.getItem(MODE_KEY)) ?? (await positionMode());
  const update = Updates.updateId ? Updates.updateId.slice(0, 8) : "embedded";
  let permission: string | null = null;
  let updatesRunning: boolean | null = null;
  if (Location) {
    permission = (await Location.getForegroundPermissionsAsync().catch(() => null))?.ios?.scope ?? null;
    updatesRunning = await Location.hasStartedLocationUpdatesAsync(POSITION_TASK).catch(() => null);
  }
  return {
    mode,
    trigger,
    batteryLevel,
    batteryState,
    lowPowerMode,
    fixes,
    appVersion: `${Updates.runtimeVersion ?? "?"}/${update}`,
    permission,
    appState: AppState.currentState ?? null,
    updatesRunning,
  };
}

/** Sends waiting crossings, the held trail and the position (if any). Crossings and trail stay held when it fails. */
async function send(position: Pos | null, newCrossings: Crossing[] = [], trigger: Trigger = "position"): Promise<void> {
  const queued = await readJson<Crossing[]>(PENDING_KEY, []);
  const crossings = [...queued, ...newCrossings].slice(-50);
  if (newCrossings.length) await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(crossings));
  const trail = await readJson<Pos[]>(TRAIL_KEY, []);
  if (!crossings.length && !position && !trail.length) return;
  const fixes = Number((await AsyncStorage.getItem(FIXES_KEY)) ?? 0) || 0;
  const diag = await diagnostics(trigger, fixes);
  const r = await callOp("report_location", { crossings, position, ...(trail.length ? { trail } : {}), diag });
  if ("error" in r) {
    console.warn("[location] report failed:", r.error);
    return;
  }
  // Fixes counted while this report was on its way stay for the next one.
  const fixesNow = Number((await AsyncStorage.getItem(FIXES_KEY)) ?? 0) || 0;
  await AsyncStorage.setItem(FIXES_KEY, String(Math.max(0, fixesNow - fixes)));
  await AsyncStorage.removeItem(PENDING_KEY);
  // Points held while this report was on its way stay for the next one.
  const held = await readJson<Pos[]>(TRAIL_KEY, []);
  const sentUpTo = trail.length ? trail[trail.length - 1].at : null;
  const rest = r.result.trailDays > 0 && sentUpTo ? held.filter((p) => p.at > sentUpTo) : [];
  await AsyncStorage.setItem(TRAIL_KEY, JSON.stringify(rest));
  const before = Number((await AsyncStorage.getItem(TRAIL_DAYS_KEY)) ?? 0);
  await AsyncStorage.setItem(TRAIL_DAYS_KEY, String(r.result.trailDays));
  if (r.result.sharing) {
    await setAtPlace(r.result.placeId);
    // The trail was turned on / off from another device: switch how positions are collected.
    if (before > 0 !== r.result.trailDays > 0) await startPositionUpdates(false).catch(() => {});
  }
  if (position) await AsyncStorage.setItem(LAST_SENT_KEY, JSON.stringify(position));
  // Sharing was paused from another device: stop asking iOS for updates.
  if (!r.result.sharing) await stopTracking({ tellServer: false });
}

function queue(fn: () => Promise<void>): Promise<void> {
  const run = (sending ?? Promise.resolve()).then(fn, fn).catch((e) => console.warn("[location]", e));
  sending = run;
  return run;
}

if (Location && TaskManager) {
  const L = Location;
  TaskManager.defineTask(GEOFENCE_TASK, async ({ data, error }: any) => {
    if (error || !data?.region?.identifier) return;
    const kind = data.eventType === L.GeofencingEventType.Enter ? "ENTER" : data.eventType === L.GeofencingEventType.Exit ? "EXIT" : null;
    if (!kind) return;
    const crossing: Crossing = { placeId: String(data.region.identifier), kind, at: new Date().toISOString() };
    const last = await L.getLastKnownPositionAsync({ maxAge: 5 * 60 * 1000 }).catch(() => null);
    await queue(() => send(last ? posOf(last) : null, [crossing], "geofence"));
    // Arriving: light positions while there; leaving: GPS for the way (same session, see startPositionUpdates).
    await setAtPlace(kind === "ENTER" ? crossing.placeId : null);
  });

  TaskManager.defineTask(POSITION_TASK, async ({ data, error }: any) => {
    const locations: LocationNS.LocationObject[] | undefined = data?.locations;
    if (error || !locations?.length) return;
    const counted = Number((await AsyncStorage.getItem(FIXES_KEY)) ?? 0) || 0;
    await AsyncStorage.setItem(FIXES_KEY, String(counted + locations.length));
    await bufferTrail(locations.map(posOf));
    const pos = posOf(locations[locations.length - 1]);
    const last = await readJson<Pos | null>(LAST_SENT_KEY, null);
    const due = !last || Date.parse(pos.at) - Date.parse(last.at) >= SEND_EVERY_MS || metersBetween(last, pos) >= SEND_AFTER_METERS;
    const pending = await readJson<Crossing[]>(PENDING_KEY, []);
    if (due || pending.length) await queue(() => send(pos));
  });
}

export type TrackingStatus =
  | { supported: false }
  | { supported: true; enabled: boolean; foreground: string; background: string; geofencing: boolean; positions: boolean };

export async function trackingStatus(): Promise<TrackingStatus> {
  if (!Location || !TaskManager) return { supported: false };
  const [fg, bg, enabled, geofencing, positions] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    Location.getBackgroundPermissionsAsync(),
    AsyncStorage.getItem(ENABLED_KEY),
    Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false),
    Location.hasStartedLocationUpdatesAsync(POSITION_TASK).catch(() => false),
  ]);
  return { supported: true, enabled: enabled === "1", foreground: fg.status, background: bg.status, geofencing, positions };
}

/** Points iOS at the closest places (it watches at most 20). Call when places change or the phone has moved. */
export async function refreshWatchedPlaces(near?: { latitude: number; longitude: number } | null): Promise<number> {
  if (!Location) return 0;
  const r = await callOp("list_places", {});
  if ("error" in r) throw new Error(r.error);
  const places = placesToWatch(r.result.places, near ?? null);
  if (!places.length) {
    if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false)) await Location.stopGeofencingAsync(GEOFENCE_TASK);
    return 0;
  }
  await Location.startGeofencingAsync(
    GEOFENCE_TASK,
    places.map((p) => ({ identifier: p.id, latitude: p.latitude, longitude: p.longitude, radius: placeRadius(p), notifyOnEnter: true, notifyOnExit: true })),
  );
  return places.length;
}

/**
 * Turns sharing on: asks for "Always" location (iOS asks While Using first,
 * then offers Always), starts the geofences and position updates, and sends
 * where the phone is now. Returns a problem to show, or null.
 */
export async function startTracking(): Promise<string | null> {
  if (!Location) return "This version of the app can't share location yet: update it from TestFlight.";
  if (!(await Location.hasServicesEnabledAsync())) return "Location Services are off: turn them on in iPhone Settings → Privacy & Security.";
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== "granted") return "Home Hub needs location access: allow it in iPhone Settings → Home Hub → Location.";
  const bg = await Location.requestBackgroundPermissionsAsync();
  if (bg.status !== "granted") return "Choose “Always” for Home Hub in iPhone Settings → Home Hub → Location, so arrivals are noticed with the app closed.";

  const on = await callOp("set_location_sharing", { sharing: true });
  if ("error" in on) return on.error;
  await AsyncStorage.setItem(ENABLED_KEY, "1");

  const here = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null);
  await refreshWatchedPlaces(here?.coords ?? null);
  await startPositionUpdates();
  if (here) await queue(() => send(posOf(here), [], "start"));
  return null;
}

/** Turns sharing off on this phone; by default also tells the server (which forgets where you are). */
export async function stopTracking({ tellServer = true }: { tellServer?: boolean } = {}): Promise<string | null> {
  await Promise.all([ENABLED_KEY, PENDING_KEY, LAST_SENT_KEY, TRAIL_KEY, AT_PLACE_KEY, MODE_KEY, FIXES_KEY].map((k) => AsyncStorage.removeItem(k)));
  if (Location) {
    if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false)) await Location.stopGeofencingAsync(GEOFENCE_TASK);
    if (await Location.hasStartedLocationUpdatesAsync(POSITION_TASK).catch(() => false)) await Location.stopLocationUpdatesAsync(POSITION_TASK);
  }
  if (!tellServer) return null;
  const r = await callOp("set_location_sharing", { sharing: false });
  return "error" in r ? r.error : null;
}

/**
 * On app open: when sharing is on, re-picks the watched places for where the
 * phone is (places may have changed) and sends a fresh position. Quiet on
 * failure.
 */
export async function resumeTracking(): Promise<void> {
  if (!Location || (await AsyncStorage.getItem(ENABLED_KEY)) !== "1") return;
  const bg = await Location.getBackgroundPermissionsAsync();
  if (bg.status !== "granted") return;
  const here = await Location.getLastKnownPositionAsync({ maxAge: 10 * 60 * 1000 }).catch(() => null);
  await refreshWatchedPlaces(here?.coords ?? null).catch(() => {});
  // Always (re)start: iOS may have paused the updates, and they don't resume on their own.
  await startPositionUpdates().catch(() => {});
  if (here) await queue(() => send(posOf(here), [], "open"));
}

/** Where the phone is now, for "use my location" when adding a place. */
export async function currentPosition(): Promise<{ latitude: number; longitude: number; accuracy: number | null } | string> {
  if (!Location) return "This version of the app can't read location yet: update it from TestFlight.";
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== "granted") return "Home Hub needs location access: allow it in iPhone Settings → Home Hub → Location.";
  const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  return { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy ?? null };
}

/** Where the phone was lately, without asking for permission (null when not allowed or unknown). */
export async function knownPosition(): Promise<{ latitude: number; longitude: number } | null> {
  if (!Location) return null;
  try {
    if ((await Location.getForegroundPermissionsAsync()).status !== "granted") return null;
    const p = await Location.getLastKnownPositionAsync({ maxAge: 30 * 60 * 1000 });
    return p ? { latitude: p.coords.latitude, longitude: p.coords.longitude } : null;
  } catch {
    return null;
  }
}

/** Sets how long this person's trail is kept (0 = none: the kept trail is deleted). Returns a problem, or null. */
export async function setTrailDays(days: 0 | 7 | 30 | 90): Promise<string | null> {
  const r = await callOp("set_location_trail", { days });
  if ("error" in r) return r.error;
  await AsyncStorage.setItem(TRAIL_DAYS_KEY, String(days));
  if (!days) await AsyncStorage.removeItem(TRAIL_KEY);
  if ((await AsyncStorage.getItem(ENABLED_KEY)) === "1") await startPositionUpdates().catch(() => {});
  return null;
}
