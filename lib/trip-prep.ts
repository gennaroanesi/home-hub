// Trip prep: what every trip gets automatically.
//
//  1. Checklist templates flagged `autoAttachTrips` are copied onto the
//     trip (once each: the copy remembers `sourceTemplateId`; its name
//     drops "template", checklistNameFromTemplate). A deleted
//     copy comes back on the next save; to drop one from a trip, archive
//     it (archived copies still count as attached). Flagging a template
//     later adds it to every upcoming trip.
//  2. The "last look" before leaving is a reminder rule, not a row per
//     trip: a reminder before each trip with the TRIP_CHECKLIST built-in
//     (lib/reminders.ts) lists what's still unchecked (departureMessage),
//     timed from the first leg's departure (tripDeparture).
//
//  3. Once a trip is over (endDate before today), its checklists are
//     archived (archivePastTripChecklists), once: a list unarchived by hand
//     keeps its archivedAt and is left alone.
//
// ensureTripPrep is idempotent and runs after every trip / leg save (web,
// phone, Janet) and from the reminder sweep for upcoming trips, so a save
// path that forgets to call it is caught within minutes.

import { DEFAULT_HOUSEHOLD_TZ } from "./reminder-schedule";
import { parseLegIso } from "./trip";
import { archivePatch, copyChecklist } from "./checklist";


type Loc = { timezone?: string | null } | null | undefined;
export type PrepLeg = { departAt?: string | null; fromLocation?: Loc; sortOrder?: number | null };

/** UTC offset (ms) of `tz` at the instant `utcMs`. */
function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - utcMs;
}

/** The real instant of a leg's stored wall clock (see lib/trip.ts) in `tz`. */
export function legInstant(iso: string | null | undefined, tz: string): Date | null {
  const p = parseLegIso(iso);
  if (!p) return null;
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  let utc = wall - tzOffsetMs(wall, tz);
  utc = wall - tzOffsetMs(utc, tz); // second pass settles DST edges
  return new Date(utc);
}

/** When the trip's first leg leaves, as a real instant (its origin's timezone, else the household's). */
export function tripDeparture(legs: PrepLeg[], fallbackTz: string = DEFAULT_HOUSEHOLD_TZ): Date | null {
  let first: Date | null = null;
  for (const l of legs) {
    let tz = l.fromLocation?.timezone?.trim() || fallbackTz;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
    } catch {
      tz = fallbackTz;
    }
    const at = legInstant(l.departAt, tz);
    if (at && (!first || at < first)) first = at;
  }
  return first;
}

/**
 * The text sent when the reminder fires: what's still unchecked on the
 * trip's checklists, grouped by list (capped), or an all-clear.
 */
export function departureMessage(
  tripName: string,
  lists: { name: string; items: { text: string; isDone?: boolean | null }[] }[],
  maxItems = 15,
  /** "5 hours": how long before leaving this goes out. */
  lead: string | null = null,
): string {
  const open = lists.map((l) => ({ name: l.name, items: l.items.filter((i) => !i.isDone) })).filter((l) => l.items.length);
  const head = `Last look before ${tripName}${lead ? `: you leave in about ${lead}` : ""}.`;
  if (lists.length === 0) return `${head} No checklists on this trip.`;
  if (open.length === 0) return `${head} Every checklist is done ✅`;
  const total = open.reduce((n, l) => n + l.items.length, 0);
  const lines: string[] = [];
  let shown = 0;
  for (const l of open) {
    if (shown >= maxItems) break;
    lines.push(`*${l.name}*`);
    for (const i of l.items) {
      if (shown >= maxItems) break;
      lines.push(`• ${i.text}`);
      shown++;
    }
  }
  if (total > shown) lines.push(`…and ${total - shown} more`);
  return `${head} Still unchecked:\n${lines.join("\n")}`;
}

// ── I/O ───────────────────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
type Client = { models: any };

async function listAll(model: any, args: Record<string, unknown>): Promise<any[]> {
  const out: any[] = [];
  let nextToken: string | null | undefined;
  do {
    const res = await model.list({ ...args, limit: 1000, nextToken });
    if (res.errors?.length) throw new Error(res.errors[0].message);
    out.push(...(res.data ?? []));
    nextToken = res.nextToken;
  } while (nextToken);
  return out;
}

export type TripPrepResult = { checklistsAdded: string[] };

/**
 * Attach the auto templates to one trip.
 * Past trips (ended before today) are left alone.
 */
export async function ensureTripPrep(
  c: Client,
  tripId: string,
  opts: { now?: Date } = {},
): Promise<TripPrepResult> {
  const now = opts.now ?? new Date();
  const result: TripPrepResult = { checklistsAdded: [] };
  const { data: trip } = await c.models.homeTrip.get({ id: tripId });
  if (!trip) return result;
  if (trip.endDate && trip.endDate < now.toISOString().slice(0, 10)) return result;

  const [templates, onTrip] = await Promise.all([
    listAll(c.models.homeChecklist, { filter: { entityType: { eq: "TEMPLATE" }, autoAttachTrips: { eq: true } } }),
    listAll(c.models.homeChecklist, { filter: { entityType: { eq: "TRIP" }, entityId: { eq: tripId } } }),
  ]);
  const have = new Set(onTrip.map((l) => l.sourceTemplateId).filter(Boolean));
  let order = onTrip.length;
  for (const t of templates.filter((t) => t.isArchived !== true && !have.has(t.id)).sort((a, b) => a.name.localeCompare(b.name))) {
    const copy = await copyChecklist(c, t, { entityType: "TRIP", entityId: tripId, sortOrder: order++ });
    result.checklistsAdded.push(copy.name);
  }

  return result;
}

/**
 * Archive the checklists of trips that ended before `today` (YYYY-MM-DD),
 * each once: one with an archivedAt was archived before (and maybe brought
 * back on purpose), so it's skipped. Returns the ids archived.
 */
export async function archivePastTripChecklists(c: Client, today: string, now: Date = new Date()): Promise<string[]> {
  const [trips, lists] = await Promise.all([
    listAll(c.models.homeTrip, {}),
    listAll(c.models.homeChecklist, { filter: { entityType: { eq: "TRIP" } } }),
  ]);
  const ended = new Set(trips.filter((t) => t.endDate && t.endDate < today).map((t) => t.id));
  const archived: string[] = [];
  for (const l of lists) {
    if (!ended.has(l.entityId) || l.isArchived === true || l.archivedAt) continue;
    const { errors } = await c.models.homeChecklist.update({ id: l.id, ...archivePatch(true, now) });
    if (errors?.length) throw new Error(`archiving "${l.name}": ${errors[0].message}`);
    archived.push(l.id);
  }
  return archived;
}

/** ensureTripPrep that never throws (for save paths: the trip is saved either way). */
export async function ensureTripPrepQuietly(c: Client, tripId: string, opts?: { now?: Date }): Promise<TripPrepResult | null> {
  try {
    return await ensureTripPrep(c, tripId, opts);
  } catch (e) {
    console.warn(`[trip-prep] ${tripId}:`, e);
    return null;
  }
}
