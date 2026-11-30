// Colors for the calendar and week views, in one place so web and phone
// agree and nothing is picked at random:
//
// - Personal events follow the person's own color (homePerson.color, set on
//   Household): a pastel tint of it as the fill, the color itself as the
//   left edge. Several people: a gradient of their tints. Feed events count
//   as their owners' (the event's people, else the feed's owners).
// - Household events (nobody, or everyone): a neutral pastel.
// - Day statuses and trip types: fixed pastel fills, each a clearly different
//   hue, with a darker "ink" of the same hue for text and outlines.
// Pure (no imports), so the phone can use it too.

export type DayStatusKey =
  | "WORKING_HOME"
  | "WORKING_OFFICE"
  | "TRAVEL"
  | "VACATION"
  | "WEEKEND_HOLIDAY"
  | "PTO"
  | "CHOICE_DAY"
  // Care (a baby / kid): lib/person-features.ts
  | "DAYCARE"
  | "NANNY"
  | "WITH_US"
  | "FAMILY_CARE";

export interface Swatch {
  /** Pastel background / stripe. */
  fill: string;
  /** Darker shade of the same hue: text, outlines, small dots. */
  ink: string;
}

export const DAY_STATUS_COLORS: Record<DayStatusKey, Swatch> = {
  WORKING_HOME: { fill: "#BFD7F2", ink: "#2F5D8A" }, // blue
  WORKING_OFFICE: { fill: "#B5E3CF", ink: "#2D6B55" }, // mint
  TRAVEL: { fill: "#FFD6A5", ink: "#A35B12" }, // peach
  VACATION: { fill: "#F8B4AA", ink: "#A83A2C" }, // coral
  WEEKEND_HOLIDAY: { fill: "#DCEBB4", ink: "#5B7A1F" }, // pistachio
  PTO: { fill: "#D9C8F6", ink: "#5E3FA8" }, // lavender
  CHOICE_DAY: { fill: "#F9C4DD", ink: "#A3326A" }, // pink
  DAYCARE: { fill: "#FFEC9E", ink: "#7A6400" }, // lemon
  NANNY: { fill: "#C7E9F1", ink: "#1F6E80" }, // aqua
  WITH_US: { fill: "#E2D9CF", ink: "#6B5644" }, // oat
  FAMILY_CARE: { fill: "#F3D4EE", ink: "#8A3B7C" }, // orchid
};

/** Trip bars and their flights on the calendar (pastel; TRIP_TYPE_CONFIG keeps the strong colors for chips). */
export const TRIP_TYPE_COLORS: Record<string, Swatch> = {
  LEISURE: { fill: "#FBE7A1", ink: "#8A6A00" }, // butter
  WORK: { fill: "#CBD5E1", ink: "#334155" }, // slate
  FLYING: { fill: "#BAE0FD", ink: "#1E5F8C" }, // sky
  FAMILY: { fill: "#FBCFE8", ink: "#9D2A68" }, // rose
};

export const HOUSEHOLD_SWATCH: Swatch = { fill: "#E5E7EB", ink: "#374151" };
export const DEFAULT_PERSON_COLOR = "#6B7280";

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

function rgb(hex: string): [number, number, number] | null {
  const m = HEX.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

const toHex = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0");

/** A pastel tint of a color: mixed with white (0 = the color, 1 = white). Unreadable input → the household grey. */
export function tint(hex: string | null | undefined, amount = 0.72): string {
  const c = rgb(hex ?? "");
  if (!c) return HOUSEHOLD_SWATCH.fill;
  return `#${c.map((v) => toHex(v + (255 - v) * amount)).join("")}`;
}

/** The color itself, normalized to #rrggbb (or the default grey). */
export function solid(hex: string | null | undefined): string {
  const c = rgb(hex ?? "");
  return c ? `#${c.map(toHex).join("")}` : DEFAULT_PERSON_COLOR;
}

/** Fill, left edge and text for an event belonging to these people's colors (none = household). */
export function personEventStyle(colors: (string | null | undefined)[]): { background: string; borderLeft: string; color: string } {
  if (!colors.length) return { background: HOUSEHOLD_SWATCH.fill, borderLeft: `3px solid #9CA3AF`, color: HOUSEHOLD_SWATCH.ink };
  const tints = colors.map((c) => tint(c));
  return {
    background: tints.length === 1 ? tints[0] : `linear-gradient(90deg, ${tints.join(", ")})`,
    borderLeft: `3px solid ${solid(colors[0])}`,
    color: "#1F2937",
  };
}
