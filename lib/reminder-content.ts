// What a reminder before each trip / flight / hotel fires for, and the
// built-in flight and hotel messages (lib/reminders.ts). Pure: the reminder
// sweep loads the rows. Times on legs and reservations are wall clock at
// their place (legInstant reads them in its timezone).

import { legInstant, tripDeparture } from "./trip-prep";
import type { RelativeTo, ReminderTarget } from "./reminders";

type Loc = { city?: string | null; country?: string | null; timezone?: string | null; airportCode?: string | null } | null | undefined;
export type TripRow = { id: string; name: string; startDate?: string | null; endDate?: string | null; participantIds?: (string | null)[] | null };
export type LegRow = {
  id: string;
  tripId: string;
  mode?: string | null;
  departAt?: string | null;
  arriveAt?: string | null;
  fromLocation?: Loc;
  toLocation?: Loc;
  airline?: string | null;
  flightNumber?: string | null;
  confirmationCode?: string | null;
  notes?: string | null;
  sortOrder?: number | null;
};
export type ReservationRow = {
  id: string;
  tripId: string;
  type?: string | null;
  name: string;
  startAt?: string | null;
  endAt?: string | null;
  location?: Loc;
  confirmationCode?: string | null;
  notes?: string | null;
};

const FLIGHT_MODES = new Set(["COMMERCIAL_FLIGHT", "PERSONAL_FLIGHT"]);

function validTz(tz: string | null | undefined, fallback: string): string {
  const t = tz?.trim();
  if (!t) return fallback;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: t });
    return t;
  } catch {
    return fallback;
  }
}

const participants = (t: TripRow | undefined) => ((t?.participantIds ?? []) as (string | null)[]).filter((x): x is string => !!x);

/** The trips / flights / hotels a relative reminder can fire for, with their times as instants. */
export function reminderTargets(kind: RelativeTo, trips: TripRow[], legs: LegRow[], reservations: ReservationRow[], householdTz: string): ReminderTarget[] {
  const tripById = new Map(trips.map((t) => [t.id, t]));
  if (kind === "TRIP") {
    return trips.flatMap((t) => {
      const mine = legs.filter((l) => l.tripId === t.id);
      // The first leg's departure; without legs, 8am on the start date at home.
      const at = tripDeparture(mine, householdTz) ?? (t.startDate ? legInstant(`${t.startDate}T08:00`, householdTz) : null);
      return at ? [{ key: `trip:${t.id}`, at, label: t.name, tripId: t.id, participantIds: participants(t) }] : [];
    });
  }
  if (kind === "FLIGHT") {
    return legs.flatMap((l) => {
      if (!FLIGHT_MODES.has(l.mode ?? "") || !tripById.has(l.tripId)) return [];
      const at = legInstant(l.departAt, validTz(l.fromLocation?.timezone, householdTz));
      return at ? [{ key: `leg:${l.id}`, at, label: flightName(l), tripId: l.tripId, participantIds: participants(tripById.get(l.tripId)) }] : [];
    });
  }
  return reservations.flatMap((r) => {
    if (r.type !== "HOTEL" || !tripById.has(r.tripId)) return [];
    const at = legInstant(r.startAt, validTz(r.location?.timezone, householdTz));
    return at ? [{ key: `res:${r.id}`, at, label: r.name, tripId: r.tripId, participantIds: participants(tripById.get(r.tripId)) }] : [];
  });
}

/** "Sat, Dec 12, 2:05 PM" from a wall-clock ISO string (no timezone shift). */
export function wallClock(iso: string | null | undefined): string {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return "";
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
}

const place = (l: Loc) => l?.airportCode?.trim() || l?.city?.trim() || "";

function flightName(l: LegRow): string {
  const num = [l.airline?.trim(), l.flightNumber?.trim()].filter(Boolean).join(" ");
  const route = [place(l.fromLocation), place(l.toLocation)].filter(Boolean).join(" → ");
  return [num, route].filter(Boolean).join(" ") || "Flight";
}

/** The built-in flight message: check in, then the flight's details. */
export function flightText(l: LegRow, tripName: string): { title: string; text: string } {
  const lines = [
    `✈️ *${flightName(l)}* (${tripName})`,
    `Departs ${wallClock(l.departAt)}${l.arriveAt ? ` · arrives ${wallClock(l.arriveAt)}` : ""}`,
    l.confirmationCode ? `Confirmation: ${l.confirmationCode}` : null,
    l.mode === "COMMERCIAL_FLIGHT" ? "Online check-in should be open: check in and get the boarding pass." : null,
    l.notes?.trim() || null,
  ].filter(Boolean);
  return { title: `Flight: ${flightName(l)}`, text: lines.join("\n") };
}

/** The built-in hotel message: when check-in is, the confirmation, the notes. */
export function hotelText(r: ReservationRow, tripName: string): { title: string; text: string } {
  const where = [r.location?.city, r.location?.country].filter(Boolean).join(", ");
  const lines = [
    `🏨 *${r.name}* (${tripName})`,
    `Check-in ${wallClock(r.startAt)}${r.endAt ? ` · check-out ${wallClock(r.endAt)}` : ""}${where ? ` · ${where}` : ""}`,
    r.confirmationCode ? `Confirmation: ${r.confirmationCode}` : null,
    r.notes?.trim() || null,
  ].filter(Boolean);
  return { title: `Hotel: ${r.name}`, text: lines.join("\n") };
}
