// Where the household's people are: places (homePlace), each person's
// current state (homePersonLocation) and their arrivals / departures
// (homeLocationEvent). The phone reports geofence crossings and its latest
// position (mobile/lib/location-tracking.ts → report_location); this file
// turns a report into the new state and the visits it adds, the same way for
// every caller. Pure: no I/O. docs/location.md.

export const DEFAULT_RADIUS_METERS = 150;
export const MIN_RADIUS_METERS = 50;
export const MAX_RADIUS_METERS = 2000;
/** Visits are kept this long (homeLocationEvent.expiresAt). */
export const VISIT_DAYS = 30;
/** iOS watches at most 20 regions per app: the phone picks the closest. */
export const MAX_WATCHED_PLACES = 20;
/** A position less precise than this never moves anyone in or out of a place. */
const MAX_USABLE_ACCURACY = 500;

export const PLACE_KINDS = ["HOME", "WORK", "CARE", "SCHOOL", "STORE", "GYM", "FAMILY", "OTHER"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
export const PLACE_KIND_LABELS: Record<PlaceKind, string> = {
  HOME: "Home",
  WORK: "Work",
  CARE: "Daycare / care",
  SCHOOL: "School",
  STORE: "Store",
  GYM: "Gym",
  FAMILY: "Family",
  OTHER: "Other",
};

export type PlaceLike = {
  id: string;
  name: string;
  kind?: string | null;
  latitude: number;
  longitude: number;
  radiusMeters?: number | null;
};

export type Position = { latitude: number; longitude: number; accuracy?: number | null; at: string };

export type LocationState = {
  placeId: string | null;
  placeName: string | null;
  arrivedAt: string | null;
  lastPlaceId: string | null;
  lastPlaceName: string | null;
  leftAt: string | null;
};

export const EMPTY_STATE: LocationState = { placeId: null, placeName: null, arrivedAt: null, lastPlaceId: null, lastPlaceName: null, leftAt: null };

export type CrossingKind = "ENTER" | "EXIT";
export type Crossing = { placeId: string; kind: CrossingKind; at: string };
export type Visit = Crossing & { placeName: string };

export function placeRadius(p: Pick<PlaceLike, "radiusMeters">): number {
  const r = p.radiusMeters ?? DEFAULT_RADIUS_METERS;
  return Math.min(MAX_RADIUS_METERS, Math.max(MIN_RADIUS_METERS, r));
}

/** Great-circle distance in meters. */
export function distanceMeters(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function usable(pos: Position): boolean {
  return pos.accuracy == null || pos.accuracy <= MAX_USABLE_ACCURACY;
}

/** The place a position is in: the closest one whose circle holds it (a little slack for a fuzzy fix). */
export function placeAt<P extends PlaceLike>(places: P[], pos: Position): P | null {
  if (!usable(pos)) return null;
  const slack = Math.min(pos.accuracy ?? 0, 50);
  let best: { p: P; d: number } | null = null;
  for (const p of places) {
    const d = distanceMeters(p, pos);
    if (d <= placeRadius(p) + slack && (!best || d < best.d)) best = { p, d };
  }
  return best?.p ?? null;
}

/** Whether a position is surely outside a place, not just a fuzzy fix near its edge. */
export function clearlyOutside(place: PlaceLike, pos: Position): boolean {
  if (!usable(pos)) return false;
  return distanceMeters(place, pos) > placeRadius(place) + Math.max(pos.accuracy ?? 0, 50) + 50;
}

/** The places a phone should watch: the closest MAX_WATCHED_PLACES to where it is (all of them when it doesn't know). */
export function placesToWatch<P extends PlaceLike>(places: P[], near?: { latitude: number; longitude: number } | null): P[] {
  if (!near || places.length <= MAX_WATCHED_PLACES) return places.slice(0, MAX_WATCHED_PLACES);
  return [...places].sort((a, b) => distanceMeters(a, near) - distanceMeters(b, near)).slice(0, MAX_WATCHED_PLACES);
}

/** The state's latest change: a report older than this is stale. */
function lastChange(s: LocationState): string {
  return [s.arrivedAt ?? "", s.leftAt ?? ""].sort().pop() ?? "";
}

/**
 * Applies a phone's report: geofence crossings first (oldest first), then
 * the position, which also catches a crossing iOS didn't report (watching
 * started inside a place, a missed exit). Arriving somewhere while at
 * another place leaves that one first. Crossings older than the state's
 * latest change and repeats are ignored, so a report can be resent.
 */
export function applyReport(
  state: LocationState,
  report: { crossings?: Crossing[]; position?: Position | null },
  places: PlaceLike[],
): { state: LocationState; visits: Visit[] } {
  const byId = new Map(places.map((p) => [p.id, p]));
  let s = { ...state };
  const visits: Visit[] = [];
  const leave = (at: string) => {
    if (!s.placeId) return;
    visits.push({ placeId: s.placeId, placeName: s.placeName ?? "", kind: "EXIT", at });
    s = { ...s, lastPlaceId: s.placeId, lastPlaceName: s.placeName, leftAt: at, placeId: null, placeName: null, arrivedAt: null };
  };
  const enter = (p: PlaceLike, at: string) => {
    if (s.placeId === p.id) return;
    leave(at);
    visits.push({ placeId: p.id, placeName: p.name, kind: "ENTER", at });
    s = { ...s, placeId: p.id, placeName: p.name, arrivedAt: at };
  };

  const crossings = [...(report.crossings ?? [])].sort((a, b) => a.at.localeCompare(b.at));
  for (const c of crossings) {
    if (c.at < lastChange(s)) continue;
    const place = byId.get(c.placeId);
    if (c.kind === "ENTER") {
      if (place) enter(place, c.at);
    } else if (s.placeId === c.placeId) {
      leave(c.at);
    }
  }

  const pos = report.position;
  if (pos && pos.at >= lastChange(s)) {
    const inside = placeAt(places, pos);
    if (inside) enter(inside, pos.at);
    else if (s.placeId) {
      const current = byId.get(s.placeId);
      // A place that was deleted can't hold anyone.
      if (!current || clearlyOutside(current, pos)) leave(pos.at);
    }
  }
  return { state: s, visits };
}

/** "12 min ago", "3 h ago", "2 days ago". */
export function agoText(fromIso: string, now: Date): string {
  const min = Math.max(0, Math.round((now.getTime() - Date.parse(fromIso)) / 60000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** A time of day in the household's zone, with the day when it isn't today: "5:42 PM", "Mon 5:42 PM". */
export function clockText(iso: string, now: Date, timeZone: string): string {
  const d = new Date(iso);
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(d);
  if (day(d) === day(now)) return time;
  const days = (Date.parse(day(now)) - Date.parse(day(d))) / 86400000;
  if (days === 1) return `yesterday ${time}`;
  const wd = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", ...(days >= 7 ? { month: "short", day: "numeric" } : {}) }).format(d);
  return `${wd} ${time}`;
}

/** A position older than this is "last seen", not "now". */
export const STALE_POSITION_MINUTES = 30;

/** One line on where someone is: "At Work since 9:02 AM", "Left Work at 5:42 PM (12 min ago)", "Away". */
export function whereText(
  s: LocationState & { positionAt?: string | null; sharing?: string | null },
  now: Date,
  timeZone: string,
): string {
  if (s.sharing === "PAUSED") return "Not sharing location";
  if (s.placeId) return `At ${s.placeName ?? "a saved place"} since ${clockText(s.arrivedAt ?? now.toISOString(), now, timeZone)}`;
  const parts: string[] = [];
  if (s.leftAt && s.lastPlaceName) parts.push(`Left ${s.lastPlaceName} at ${clockText(s.leftAt, now, timeZone)} (${agoText(s.leftAt, now)})`);
  else parts.push("Away from saved places");
  if (s.positionAt) parts.push(`last update ${agoText(s.positionAt, now)}`);
  return parts.join(" · ");
}

/** An Apple Maps link to a point (opens Google Maps or a browser elsewhere). */
export function mapsLink(p: { latitude: number; longitude: number }, label?: string): string {
  const q = label ? `&q=${encodeURIComponent(label)}` : "";
  return `https://maps.apple.com/?ll=${p.latitude.toFixed(6)},${p.longitude.toFixed(6)}${q}`;
}

// ── Trail (opt-in, homeLocationPoint) ───────────────────────────────────────

/** How long a trail can be kept, in days; 0 = no trail. */
export const TRAIL_DAYS = [0, 7, 30, 90] as const;
export type TrailDays = (typeof TRAIL_DAYS)[number];
/** Fixes worse than this aren't worth drawing. */
const MAX_TRAIL_ACCURACY = 200;

/**
 * The points of a report worth keeping: precise enough, newer than the
 * newest kept (`after`), oldest first, and not a repeat of the one before
 * (within 20 m and a minute).
 */
export function trailToKeep(points: Position[], after: string | null): Position[] {
  const sorted = points
    .filter((p) => (p.accuracy == null || p.accuracy <= MAX_TRAIL_ACCURACY) && (!after || p.at > after))
    .sort((a, b) => a.at.localeCompare(b.at));
  const out: Position[] = [];
  for (const p of sorted) {
    const prev = out[out.length - 1];
    if (prev && (p.at === prev.at || (distanceMeters(prev, p) < 20 && Date.parse(p.at) - Date.parse(prev.at) < 60000))) continue;
    out.push(p);
  }
  return out;
}

/** Kilometers along a trail, ignoring jumps a fuzzy fix makes (under 30 m). */
export function trailKm(points: { latitude: number; longitude: number }[]): number {
  let m = 0;
  for (let i = 1; i < points.length; i++) {
    const d = distanceMeters(points[i - 1], points[i]);
    if (d >= 30) m += d;
  }
  return Math.round(m / 100) / 10;
}

/** The point closest in time to `at` (null when none is within `withinMin` minutes). */
export function pointNear<P extends { at: string }>(points: P[], at: string, withinMin = 30): P | null {
  const t = Date.parse(at);
  let best: P | null = null;
  for (const p of points) if (!best || Math.abs(Date.parse(p.at) - t) < Math.abs(Date.parse(best.at) - t)) best = p;
  return best && Math.abs(Date.parse(best.at) - t) <= withinMin * 60000 ? best : null;
}

// ── Battery log (homeLocationLog) ───────────────────────────────────────────

/** How long the report logs are kept, in days. */
export const LOCATION_LOG_DAYS = 30;

export type LocationLogRow = {
  at: string;
  mode: string | null;
  batteryLevel: number | null;
  batteryState: string | null;
  lowPowerMode: boolean | null;
  fixes: number | null;
};

export type ModeUsage = { mode: string; hours: number; batteryPercent: number; percentPerHour: number | null; fixes: number; fixesPerHour: number | null };

/** Stretches longer than this between two reports aren't counted (the app was likely closed). Sitting at a place reports only now and then, hence 12 h. */
const MAX_LOG_GAP_MS = 12 * 3600 * 1000;

/**
 * Battery used per collection mode: each stretch between two reports, both
 * unplugged with a known level and not rising (a rise means it charged in
 * between), counts its hours and its drop for the earlier report's mode.
 * Fixes are counted for every stretch, plugged in or not.
 */
export function batteryUsage(rows: LocationLogRow[]): ModeUsage[] {
  const sorted = [...rows].sort((a, b) => a.at.localeCompare(b.at));
  const by = new Map<string, { ms: number; drop: number; fixMs: number; fixes: number }>();
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    const ms = Date.parse(b.at) - Date.parse(a.at);
    if (!(ms > 0) || ms > MAX_LOG_GAP_MS) continue;
    const mode = a.mode ?? "unknown";
    const m = by.get(mode) ?? { ms: 0, drop: 0, fixMs: 0, fixes: 0 };
    m.fixMs += ms;
    m.fixes += b.fixes ?? 0;
    const unplugged = a.batteryState === "unplugged" && b.batteryState === "unplugged";
    if (unplugged && a.batteryLevel != null && b.batteryLevel != null && b.batteryLevel <= a.batteryLevel) {
      m.ms += ms;
      m.drop += a.batteryLevel - b.batteryLevel;
    }
    by.set(mode, m);
  }
  const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
  return [...by.entries()].map(([mode, m]) => {
    const hours = m.ms / 3600000;
    const fixHours = m.fixMs / 3600000;
    return {
      mode,
      hours: round(hours),
      batteryPercent: round(m.drop * 100),
      percentPerHour: hours >= 0.25 ? round((m.drop * 100) / hours) : null,
      fixes: m.fixes,
      fixesPerHour: fixHours >= 0.25 ? round(m.fixes / fixHours) : null,
    };
  });
}
