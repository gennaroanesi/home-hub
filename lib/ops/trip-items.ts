// A trip's legs (flights, drives…) and reservations (hotels, tickets…):
// create, update and delete for every surface (web and phone through callOp,
// Janet, the API). One set of rules:
// - times are local wall-clock at the place, stored with a placeholder Z
//   (lib/trip.ts): never converted;
// - a location given on update is merged into the stored one, so a surface
//   that doesn't edit a part (the web's legs have no country) keeps it; send
//   null for a part to clear it, or null for the whole location;
// - a new one goes after the trip's others (sortOrder);
// - a leg change re-runs trip prep (the departure reminder follows the first
//   leg), a delete takes the notes, reminders, attachments and checklists
//   hanging off it (lib/ops/deletes.ts).

import { z } from "zod/v4";
import { listAllPages } from "../list-all";
import { ensureTripPrepQuietly } from "../trip-prep";
import { getHouseholdTimezone } from "../household-settings";
import { todayIso } from "../finance/dates";
import { loadPeople, resolvePeopleNames } from "./tasks";
import { PlaceOut, placeOut } from "./week";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";
import { deleteHangingOff } from "./deletes";

/* eslint-disable @typescript-eslint/no-explicit-any */

const LEG_MODES = ["COMMERCIAL_FLIGHT", "PERSONAL_FLIGHT", "CAR", "TRAIN", "BUS", "BOAT", "OTHER"] as const;
const RESERVATION_TYPES = ["HOTEL", "CAR_RENTAL", "TICKET", "TOUR", "RESTAURANT", "ACTIVITY", "OTHER"] as const;

const Loc = z
  .object({
    city: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    latitude: z.number().nullable().optional(),
    longitude: z.number().nullable().optional(),
    timezone: z.string().nullable().optional(),
    airportCode: z.string().nullable().optional().describe("ICAO (KAUS), IATA (AUS) or a private field code (TX99), as the user gave it"),
  })
  .nullable()
  .optional();

const WALL_CLOCK =
  "Local wall-clock time AT THE PLACE, as YYYY-MM-DDTHH:mm:ss.sssZ. The Z is only a storage placeholder, NOT UTC: never convert. " +
  "'4:22 PM in Austin on July 2 2026' is '2026-07-02T16:22:00.000Z'.";

const str = z.string().nullable().optional();

const LegFields = {
  mode: z.enum(LEG_MODES).optional(),
  departAt: z.string().nullable().optional().describe(`${WALL_CLOCK} At the origin.`),
  arriveAt: z.string().nullable().optional().describe(`${WALL_CLOCK} At the destination.`),
  fromLocation: Loc,
  toLocation: Loc,
  confirmationCode: str,
  url: str,
  notes: str,
  airline: str.describe("COMMERCIAL_FLIGHT"),
  flightNumber: str.describe("COMMERCIAL_FLIGHT"),
  aircraft: str.describe("PERSONAL_FLIGHT: the tail number, e.g. N12345"),
  sortOrder: z.number().int().optional(),
};

const ResFields = {
  type: z.enum(RESERVATION_TYPES).optional(),
  name: z.string().min(1).optional().describe("e.g. 'Hotel Roma', 'Colosseum guided tour'"),
  startAt: z.string().nullable().optional().describe(`${WALL_CLOCK} Check-in / start.`),
  endAt: z.string().nullable().optional().describe(`${WALL_CLOCK} Check-out / end.`),
  location: Loc,
  confirmationCode: str,
  url: str,
  cost: z.number().nullable().optional(),
  currency: str.describe("ISO code, e.g. USD, EUR"),
  notes: str,
  sortOrder: z.number().int().optional(),
};

const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z?$/;
/** A wall-clock time in the stored shape (YYYY-MM-DDTHH:mm:ss.sssZ), never converted. */
export function wallClock(v: string | null | undefined, what: string): string | null {
  if (!v) return null;
  if (!WALL.test(v)) throw new OpError(`${what} "${v}" should look like 2026-07-02T16:22:00.000Z (local time at the place)`);
  const [date, time] = v.replace(/Z$/, "").split("T");
  const [hh, mm, rest] = time.split(":");
  const [ss, ms] = (rest ?? "00").split(".");
  return `${date}T${hh}:${mm}:${ss.padStart(2, "0")}.${(ms ?? "0").padEnd(3, "0")}Z`;
}

/** The stored location after an edit: given parts replace, missing parts stay, null clears it. */
export function mergeLocation(before: Record<string, unknown> | null | undefined, given: Record<string, unknown> | null | undefined): Record<string, unknown> | null | undefined {
  if (given === undefined) return undefined;
  if (given === null) return null;
  const merged = { ...(before ?? {}) } as Record<string, unknown>;
  for (const [k, v] of Object.entries(given)) if (v !== undefined) merged[k] = typeof v === "string" ? v.trim() || null : v;
  const kept = Object.fromEntries(Object.entries(merged).filter(([, v]) => v != null));
  return Object.keys(kept).length ? kept : null;
}

const text = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null);

async function nextSortOrder(ctx: OpContext, model: string, tripId: string): Promise<number> {
  const rows = await listAllPages<{ sortOrder?: number | null }>(ctx.client.models[model], { filter: { tripId: { eq: tripId } } });
  return rows.reduce((m, r) => Math.max(m, (r.sortOrder ?? 0) + 1), 0);
}

function patchOf(input: Record<string, any>, before: Record<string, any> | null, locKeys: string[], timeKeys: string[]): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined || k === "tripId" || k === "legId" || k === "reservationId") continue;
    if (locKeys.includes(k)) patch[k] = mergeLocation(before?.[k], v);
    else if (timeKeys.includes(k)) patch[k] = wallClock(v, k);
    else if (typeof v === "string" && k !== "mode" && k !== "type") patch[k] = text(v);
    else patch[k] = v;
  }
  return patch;
}

async function mustTrip(ctx: OpContext, tripId: string) {
  const { data } = await ctx.client.models.homeTrip.get({ id: tripId });
  if (!data) throw new OpError(`No trip ${tripId}`);
}

const LegOut = z.object({ legId: z.string(), tripId: z.string() });
const ResOut = z.object({ reservationId: z.string(), tripId: z.string() });

export const createTripLeg = defineOp({
  name: "create_trip_leg",
  domain: "trips",
  access: "write",
  description:
    "Add a transportation leg (flight, drive, train…) to a trip. airline / flightNumber are for COMMERCIAL_FLIGHT, aircraft (tail number) for " +
    "PERSONAL_FLIGHT. An airport named or coded by the user ('Austin Bergstrom', KAUS, JFK, TX99) goes in fromLocation / toLocation.airportCode.",
  input: z.object({ tripId: z.string(), ...LegFields }),
  output: LegOut,
  async run(ctx, input) {
    await mustTrip(ctx, input.tripId);
    const patch = patchOf(input, null, ["fromLocation", "toLocation"], ["departAt", "arriveAt"]);
    const r = await ctx.client.models.homeTripLeg.create({
      sortOrder: await nextSortOrder(ctx, "homeTripLeg", input.tripId),
      ...patch,
      tripId: input.tripId,
    });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    await ensureTripPrepQuietly(ctx.client, input.tripId);
    return { legId: r.data.id, tripId: input.tripId };
  },
});

export const updateTripLeg = defineOp({
  name: "update_trip_leg",
  domain: "trips",
  access: "write",
  description:
    "Change a trip leg by its ID; only the fields given change. A location given is merged into the stored one (null for a part clears it). " +
    "An airport named or coded by the user goes in fromLocation / toLocation.airportCode.",
  input: z.object({ legId: z.string(), ...LegFields }),
  output: LegOut,
  async run(ctx, input) {
    const { data: before } = await ctx.client.models.homeTripLeg.get({ id: input.legId });
    if (!before) throw new OpError(`No leg ${input.legId}`);
    const patch = patchOf(input, before, ["fromLocation", "toLocation"], ["departAt", "arriveAt"]);
    const r = await ctx.client.models.homeTripLeg.update({ id: before.id, ...patch });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    await ensureTripPrepQuietly(ctx.client, before.tripId);
    return { legId: before.id, tripId: before.tripId };
  },
});

export const deleteTripLeg = defineOp({
  name: "delete_trip_leg",
  domain: "trips",
  access: "write",
  description: "Delete a trip leg by its ID, with the notes, reminders and attachments on it.",
  input: z.object({ legId: z.string() }),
  output: LegOut,
  async run(ctx, input) {
    const { data: leg } = await ctx.client.models.homeTripLeg.get({ id: input.legId });
    if (!leg) throw new OpError(`No leg ${input.legId}`);
    await deleteHangingOff(ctx, leg.id);
    const r = await ctx.client.models.homeTripLeg.delete({ id: leg.id });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    await ensureTripPrepQuietly(ctx.client, leg.tripId);
    return { legId: leg.id, tripId: leg.tripId };
  },
});

export const createTripReservation = defineOp({
  name: "create_trip_reservation",
  domain: "trips",
  access: "write",
  description:
    "Add a reservation (hotel, car rental, ticket, tour, restaurant, activity…) to a trip. Flights, trains and drives are legs (create_trip_leg).",
  input: z.object({ tripId: z.string(), ...ResFields, name: z.string().min(1) }),
  output: ResOut,
  async run(ctx, input) {
    await mustTrip(ctx, input.tripId);
    const patch = patchOf(input, null, ["location"], ["startAt", "endAt"]);
    const r = await ctx.client.models.homeTripReservation.create({
      sortOrder: await nextSortOrder(ctx, "homeTripReservation", input.tripId),
      ...patch,
      tripId: input.tripId,
    });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    return { reservationId: r.data.id, tripId: input.tripId };
  },
});

export const updateTripReservation = defineOp({
  name: "update_trip_reservation",
  domain: "trips",
  access: "write",
  description: "Change a trip reservation by its ID; only the fields given change. A location given is merged into the stored one.",
  input: z.object({ reservationId: z.string(), ...ResFields }),
  output: ResOut,
  async run(ctx, input) {
    const { data: before } = await ctx.client.models.homeTripReservation.get({ id: input.reservationId });
    if (!before) throw new OpError(`No reservation ${input.reservationId}`);
    const patch = patchOf(input, before, ["location"], ["startAt", "endAt"]);
    const r = await ctx.client.models.homeTripReservation.update({ id: before.id, ...patch });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    return { reservationId: before.id, tripId: before.tripId };
  },
});

export const deleteTripReservation = defineOp({
  name: "delete_trip_reservation",
  domain: "trips",
  access: "write",
  description: "Delete a trip reservation by its ID, with the notes, reminders and attachments (and their files) on it.",
  input: z.object({ reservationId: z.string() }),
  output: ResOut,
  async run(ctx, input) {
    const { data: res } = await ctx.client.models.homeTripReservation.get({ id: input.reservationId });
    if (!res) throw new OpError(`No reservation ${input.reservationId}`);
    await deleteHangingOff(ctx, res.id);
    const r = await ctx.client.models.homeTripReservation.delete({ id: res.id });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    return { reservationId: res.id, tripId: res.tripId };
  },
});

// ── Trips: read, create, update ─────────────────────────────────────────────
// One trip save for the web form, the phone form, Janet and the API: dates in
// order, people by name or id ("both" = the adults; unknown names refused),
// the destination merged like a leg's location, then trip prep (lib/trip-prep.ts).

const TRIP_TYPES = ["LEISURE", "WORK", "FLYING", "FAMILY"] as const;

const LegRow = z.object({
  id: z.string(),
  tripId: z.string(),
  mode: z.string().nullable(),
  departAt: z.string().nullable(),
  arriveAt: z.string().nullable(),
  fromLocation: PlaceOut.nullable(),
  toLocation: PlaceOut.nullable(),
  airline: z.string().nullable(),
  flightNumber: z.string().nullable(),
  aircraft: z.string().nullable(),
  confirmationCode: z.string().nullable(),
  url: z.string().nullable(),
  notes: z.string().nullable(),
  sortOrder: z.number().nullable(),
});
const ReservationRow = z.object({
  id: z.string(),
  tripId: z.string(),
  type: z.string().nullable(),
  name: z.string().nullable(),
  startAt: z.string().nullable(),
  endAt: z.string().nullable(),
  location: PlaceOut.nullable(),
  confirmationCode: z.string().nullable(),
  url: z.string().nullable(),
  cost: z.number().nullable(),
  currency: z.string().nullable(),
  notes: z.string().nullable(),
  sortOrder: z.number().nullable(),
});
const TripRow = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string().nullable(),
  startDate: z.string(),
  endDate: z.string(),
  destination: PlaceOut.nullable(),
  notes: z.string().nullable(),
  participantIds: z.array(z.string()),
  participants: z.array(z.string()).describe("Names; empty = the household's trip"),
  documentIds: z.array(z.string()),
  noteIds: z.array(z.string()),
});

const ids = (v: unknown) => ((v as (string | null)[] | null | undefined) ?? []).filter((x): x is string => !!x);
const strOf = (v: unknown) => (typeof v === "string" && v ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

const legRow = (l: any): z.infer<typeof LegRow> => ({
  id: l.id,
  tripId: l.tripId,
  mode: strOf(l.mode),
  departAt: strOf(l.departAt),
  arriveAt: strOf(l.arriveAt),
  fromLocation: placeOut(l.fromLocation),
  toLocation: placeOut(l.toLocation),
  airline: strOf(l.airline),
  flightNumber: strOf(l.flightNumber),
  aircraft: strOf(l.aircraft),
  confirmationCode: strOf(l.confirmationCode),
  url: strOf(l.url),
  notes: strOf(l.notes),
  sortOrder: num(l.sortOrder),
});
const reservationRow = (r: any): z.infer<typeof ReservationRow> => ({
  id: r.id,
  tripId: r.tripId,
  type: strOf(r.type),
  name: strOf(r.name),
  startAt: strOf(r.startAt),
  endAt: strOf(r.endAt),
  location: placeOut(r.location),
  confirmationCode: strOf(r.confirmationCode),
  url: strOf(r.url),
  cost: num(r.cost),
  currency: strOf(r.currency),
  notes: strOf(r.notes),
  sortOrder: num(r.sortOrder),
});
const tripRow = (t: any, names: Map<string, string>): z.infer<typeof TripRow> => ({
  id: t.id,
  name: t.name,
  type: strOf(t.type),
  startDate: t.startDate,
  endDate: t.endDate,
  destination: placeOut(t.destination),
  notes: strOf(t.notes),
  participantIds: ids(t.participantIds),
  participants: ids(t.participantIds).map((id) => names.get(id) ?? "?"),
  documentIds: ids(t.documentIds),
  noteIds: ids(t.noteIds),
});

const byOrder = (key: "departAt" | "startAt") => (a: any, b: any) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || String(a[key] ?? "").localeCompare(String(b[key] ?? ""));

export const listTrips = defineOp({
  name: "list_trips",
  domain: "trips",
  access: "read",
  description:
    "List trips, soonest first, each with its transportation legs (flights, drives…) and reservations (hotels, cars, tickets…) inline. " +
    "By default upcoming and current trips (ending today or later, in the household's time zone); includePast=true adds the ones that ended. " +
    "Leg / reservation times are local wall-clock at the place (the Z is only a placeholder, not UTC). documentIds / noteIds are the vault documents and artifacts linked to it (list_trip_links).",
  input: z.object({
    includePast: z.boolean().optional().describe("Include trips that have already ended. Default false."),
    tripId: z.string().optional().describe("Just this trip"),
  }),
  output: z.object({
    today: z.string(),
    trips: z.array(TripRow.extend({ legs: z.array(LegRow), reservations: z.array(ReservationRow) })),
  }),
  async run(ctx, input) {
    const M = ctx.client.models as any;
    const [trips, legs, reservations, people, tz] = await Promise.all([
      listAllPages<any>(M.homeTrip),
      listAllPages<any>(M.homeTripLeg),
      listAllPages<any>(M.homeTripReservation),
      loadPeople(ctx),
      getHouseholdTimezone(ctx.client),
    ]);
    const today = todayIso(tz);
    const names = new Map(people.map((p) => [p.id, p.name]));
    const shown = trips
      .filter((t) => (input.tripId ? t.id === input.tripId : input.includePast || (t.endDate ?? "") >= today))
      .sort((a, b) => String(a.startDate ?? "").localeCompare(String(b.startDate ?? "")));
    if (input.tripId && !shown.length) throw new OpError(`No trip ${input.tripId}`);
    return {
      today,
      trips: shown.map((t) => ({
        ...tripRow(t, names),
        legs: legs.filter((l) => l.tripId === t.id).sort(byOrder("departAt")).map(legRow),
        reservations: reservations.filter((r) => r.tripId === t.id).sort(byOrder("startAt")).map(reservationRow),
      })),
    };
  },
});

export const listTripLegs = defineOp({
  name: "list_trip_legs",
  domain: "trips",
  access: "read",
  description:
    "All transportation legs of a trip, in order (sortOrder, then departure). list_trips already includes them; use this when you only need one trip's legs. Times are local wall-clock at the place.",
  input: z.object({ tripId: z.string() }),
  output: z.object({ legs: z.array(LegRow) }),
  async run(ctx, { tripId }) {
    await mustTrip(ctx, tripId);
    const rows = await listAllPages<any>((ctx.client.models as any).homeTripLeg, { filter: { tripId: { eq: tripId } } });
    return { legs: rows.sort(byOrder("departAt")).map(legRow) };
  },
});

export const listTripReservations = defineOp({
  name: "list_trip_reservations",
  domain: "trips",
  access: "read",
  description: "All reservations of a trip (hotels, cars, tickets…), in order (sortOrder, then start). Times are local wall-clock at the place.",
  input: z.object({ tripId: z.string() }),
  output: z.object({ reservations: z.array(ReservationRow) }),
  async run(ctx, { tripId }) {
    await mustTrip(ctx, tripId);
    const rows = await listAllPages<any>((ctx.client.models as any).homeTripReservation, { filter: { tripId: { eq: tripId } } });
    return { reservations: rows.sort(byOrder("startAt")).map(reservationRow) };
  },
});

const Destination = z
  .object({
    city: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    latitude: z.number().nullable().optional(),
    longitude: z.number().nullable().optional(),
    timezone: z.string().nullable().optional(),
    airportCode: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const TripFields = {
  name: z.string().min(1).optional(),
  type: z.enum(TRIP_TYPES).nullable().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD"),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD"),
  destination: Destination.describe("Structured destination; on update the given parts replace, missing parts stay, null clears it"),
  notes: z.string().nullable().optional().describe("'' or null clears"),
  participants: z.array(z.string()).optional().describe("Names; ['both'] = the adults, [] = the household's trip"),
  participantIds: z.array(z.string()).optional().describe("Person ids instead of names (the app's forms)"),
};

const SavedTrip = z.object({ trip: TripRow, checklistsAdded: z.array(z.string()) });

async function participantIdsOf(ctx: OpContext, input: { participants?: string[]; participantIds?: string[] }): Promise<string[] | undefined> {
  if (input.participantIds) return [...new Set(input.participantIds.filter(Boolean))];
  if (input.participants) return resolvePeopleNames(input.participants, await loadPeople(ctx));
  return undefined;
}

async function savedTrip(ctx: OpContext, row: any): Promise<z.infer<typeof SavedTrip>> {
  const prep = await ensureTripPrepQuietly(ctx.client, row.id);
  const names = new Map((await loadPeople(ctx)).map((p) => [p.id, p.name]));
  return { trip: tripRow(row, names), checklistsAdded: prep?.checklistsAdded ?? [] };
}

export const createTrip = defineOp({
  name: "create_trip",
  domain: "trips",
  access: "write",
  description:
    "Create a trip: multi-day travel (leisure, work, flying, family). Name and dates required, the destination optional. Its checklists (templates marked for every trip) and the reminders before leaving are added automatically.",
  input: z.object({ ...TripFields, name: z.string().min(1), startDate: TripFields.startDate.unwrap(), endDate: TripFields.endDate.unwrap() }),
  output: SavedTrip,
  async run(ctx, input) {
    if (input.endDate < input.startDate) throw new OpError("The trip ends before it starts");
    const participantIds = (await participantIdsOf(ctx, input)) ?? [];
    const { data, errors } = await ctx.client.models.homeTrip.create({
      name: input.name.trim(),
      type: input.type ?? null,
      startDate: input.startDate,
      endDate: input.endDate,
      destination: mergeLocation(null, input.destination ?? null) ?? null,
      notes: text(input.notes ?? null) ?? null,
      participantIds,
    });
    if (errors?.length || !data) throw new Error(errors?.[0]?.message ?? "Couldn't create the trip");
    return savedTrip(ctx, data);
  },
});

export const updateTrip = defineOp({
  name: "update_trip",
  domain: "trips",
  access: "write",
  description: "Change a trip by its id: only the fields given change. Trip prep follows (checklists, the reminders before leaving).",
  input: z.object({ tripId: z.string(), ...TripFields }),
  output: SavedTrip,
  async run(ctx, input) {
    const { data: before } = await ctx.client.models.homeTrip.get({ id: input.tripId });
    if (!before) throw new OpError(`No trip ${input.tripId}`);
    const start = input.startDate ?? before.startDate;
    const end = input.endDate ?? before.endDate;
    if (end < start) throw new OpError("The trip ends before it starts");
    const patch: Record<string, unknown> = { id: input.tripId };
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.type !== undefined) patch.type = input.type;
    if (input.startDate !== undefined) patch.startDate = input.startDate;
    if (input.endDate !== undefined) patch.endDate = input.endDate;
    if (input.destination !== undefined) patch.destination = mergeLocation(placeOut(before.destination), input.destination) ?? null;
    if (input.notes !== undefined) patch.notes = text(input.notes) ?? null;
    const people = await participantIdsOf(ctx, input);
    if (people) patch.participantIds = people;
    const { data, errors } = await ctx.client.models.homeTrip.update(patch as any);
    if (errors?.length || !data) throw new Error(errors?.[0]?.message ?? "Couldn't update the trip");
    return savedTrip(ctx, data);
  },
});

export const tripItemOps = [listTrips, listTripLegs, listTripReservations, createTrip, updateTrip, createTripLeg, updateTripLeg, deleteTripLeg, createTripReservation, updateTripReservation, deleteTripReservation] as const;
