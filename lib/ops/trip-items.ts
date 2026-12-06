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

export const tripItemOps = [createTripLeg, updateTripLeg, deleteTripLeg, createTripReservation, updateTripReservation, deleteTripReservation] as const;
