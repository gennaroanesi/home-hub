// Home Assistant devices on the house map: which devices are in a room,
// what their state reads as, what can be done to them, and which rooms have
// a light on. Shared by the web map (pages/map.tsx), the phone's map
// (mobile/app/(tabs)/more/map.tsx) and the Devices screens. Pure.
//
// A room's devices are the ones whose HA area is the room's `haArea`, or
// the room's own name when it has none (case and punctuation ignored), plus
// those of the closets inside it. Device state is homeDevice.lastState
// (hass-sync), or a fresher live state when the screen has one.

/* eslint-disable @typescript-eslint/no-explicit-any */

export type HaState = { state?: string; attributes?: Record<string, any>; lastUpdated?: string | null };

export type DeviceLike = {
  id: string;
  entityId: string;
  friendlyName?: string | null;
  domain?: string | null;
  area?: string | null;
  isPinned?: boolean | null;
  sensitivity?: string | null;
  lastState?: unknown;
};

type RoomLike = { id: string; name: string; haArea?: string | null; parentRoomId?: string | null };

/** homeDevice.lastState is a JSON string (AWSJSON); older rows may hold the object. */
export function deviceState(d: { lastState?: unknown }): HaState | null {
  let v = d.lastState;
  try {
    while (typeof v === "string") v = JSON.parse(v);
  } catch {
    return null;
  }
  return v && typeof v === "object" ? (v as HaState) : null;
}

/** "Living Room" ≈ "living-room" ≈ "livingroom". */
export const areaKey = (s: string | null | undefined): string => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The HA area a room stands for: its haArea, else its name. */
export const roomAreaKey = (r: RoomLike): string => areaKey(r.haArea?.trim() || r.name);

/** Domains shown in a room, in this order. Lights first: "what's on" is the question. */
const DOMAIN_ORDER = ["light", "switch", "fan", "climate", "lock", "cover", "media_player", "vacuum", "camera", "alarm_control_panel", "humidifier", "water_heater"];

/**
 * Worth listing in a room: every light, and any other device someone pinned
 * (hass-sync pins climate / locks / covers; Unifi's dozens of camera
 * switches stay out until pinned).
 */
export const showInRoom = (d: DeviceLike): boolean => d.domain === "light" || !!d.isPinned;

const domainRank = (d: DeviceLike) => {
  const i = DOMAIN_ORDER.indexOf(d.domain ?? "");
  return i < 0 ? DOMAIN_ORDER.length : i;
};

export const deviceName = (d: DeviceLike): string => d.friendlyName?.trim() || d.entityId;

/** The room's devices (its closets' too), lights first, then by name. */
export function devicesInRoom<D extends DeviceLike>(roomId: string, rooms: RoomLike[], devices: D[]): D[] {
  const ids = new Set<string>([roomId]);
  // The room and every space inside it (closets inside closets).
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of rooms) if (r.parentRoomId && ids.has(r.parentRoomId) && !ids.has(r.id)) (ids.add(r.id), (grew = true));
  }
  const keys = new Set(rooms.filter((r) => ids.has(r.id)).map(roomAreaKey).filter(Boolean));
  return devices
    .filter((d) => showInRoom(d) && keys.has(areaKey(d.area)))
    .sort((a, b) => domainRank(a) - domainRank(b) || deviceName(a).localeCompare(deviceName(b)));
}

/** HA areas with devices to show that no room on the map stands for (so the room's HA area can be set). */
export function unmatchedAreas(rooms: RoomLike[], devices: DeviceLike[]): { area: string; count: number }[] {
  const keys = new Set(rooms.map(roomAreaKey));
  const out = new Map<string, { area: string; count: number }>();
  for (const d of devices) {
    if (!showInRoom(d) || !d.area?.trim() || keys.has(areaKey(d.area))) continue;
    const k = areaKey(d.area);
    out.set(k, { area: d.area.trim(), count: (out.get(k)?.count ?? 0) + 1 });
  }
  return [...out.values()].sort((a, b) => a.area.localeCompare(b.area));
}

/** Every HA area the devices name, for the room form's picker. */
export function knownAreas(devices: DeviceLike[]): string[] {
  const by = new Map<string, string>();
  for (const d of devices) if (d.area?.trim() && !by.has(areaKey(d.area))) by.set(areaKey(d.area), d.area.trim());
  return [...by.values()].sort((a, b) => a.localeCompare(b));
}

export type DeviceTone = "on" | "off" | "warn" | "ok" | "muted";

/** How a device's state reads: "On · 60%", "71° → 68° · heat", "Unlocked" (warn). */
export function deviceStatus(domain: string | null | undefined, s: HaState | null): { label: string; tone: DeviceTone; on: boolean } {
  const state = s?.state ?? "";
  const a = s?.attributes ?? {};
  if (!s || !state) return { label: "No data", tone: "muted", on: false };
  if (state === "unavailable" || state === "unknown") return { label: "Unavailable", tone: "muted", on: false };
  switch (domain) {
    case "light": {
      if (state !== "on") return { label: "Off", tone: "off", on: false };
      const pct = typeof a.brightness === "number" ? Math.round((a.brightness / 255) * 100) : null;
      return { label: pct != null ? `On · ${pct}%` : "On", tone: "on", on: true };
    }
    case "switch":
    case "fan":
    case "humidifier":
      return state === "on" ? { label: "On", tone: "on", on: true } : { label: "Off", tone: "off", on: false };
    case "lock":
      return state === "locked" ? { label: "Locked", tone: "ok", on: false } : { label: cap(state), tone: "warn", on: false };
    case "cover":
      return state === "closed" ? { label: "Closed", tone: "ok", on: false } : { label: cap(state), tone: "warn", on: false };
    case "climate": {
      const unit = a.temperature_unit === "°C" ? "°C" : "°";
      const parts: string[] = [];
      if (typeof a.current_temperature === "number") parts.push(`${Math.round(a.current_temperature)}${unit}`);
      if (typeof a.temperature === "number") parts.push(`→ ${Math.round(a.temperature)}${unit}`);
      if (state !== "off") parts.push(state);
      return { label: parts.join(" ") || cap(state), tone: state === "off" ? "off" : "on", on: state !== "off" };
    }
    case "media_player":
      return { label: cap(state), tone: state === "playing" ? "on" : "off", on: state === "playing" || state === "on" };
    default: {
      const unit = a.unit_of_measurement;
      return { label: unit ? `${state} ${unit}` : cap(state), tone: "off", on: false };
    }
  }
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ") : s);

/** Whether the app offers controls for it: a null sensitivity is READ_ONLY, like the server's. */
export const controllable = (d: { sensitivity?: string | null }): boolean => (d.sensitivity ?? "READ_ONLY") !== "READ_ONLY";

/** What can be done to it now: one toggle for lights / switches / fans, lock / unlock, open / close. */
export function deviceActions(domain: string | null | undefined, s: HaState | null): { label: string; service: string }[] {
  const state = s?.state;
  if (!state || state === "unavailable") return [];
  switch (domain) {
    case "light":
    case "switch":
    case "fan":
      return [state === "on" ? { label: "Turn off", service: "turn_off" } : { label: "Turn on", service: "turn_on" }];
    case "lock":
      return [state === "locked" ? { label: "Unlock", service: "unlock" } : { label: "Lock", service: "lock" }];
    case "cover":
      return [state === "closed" ? { label: "Open", service: "open_cover" } : { label: "Close", service: "close_cover" }];
    default:
      return [];
  }
}

/** Rooms on the map with a light on (a closet's light lights the closet, not its room). */
export function litRooms(rooms: RoomLike[], devices: DeviceLike[], live?: Record<string, HaState>): string[] {
  const on = new Set(devices.filter((d) => d.domain === "light" && (live?.[d.entityId] ?? deviceState(d))?.state === "on").map((d) => areaKey(d.area)));
  return rooms.filter((r) => on.has(roomAreaKey(r))).map((r) => r.id);
}

/** A device with the freshest state the screen has (live from HA, else the synced one). */
export const withLive = (d: DeviceLike, live?: Record<string, HaState>): HaState | null => live?.[d.entityId] ?? deviceState(d);
