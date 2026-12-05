// Read ops for one trip, one flight, one hotel, written out as text: the
// sections of the reminders before each trip / flight / hotel (blocks with
// {{tripId}} / {{legId}} / {{reservationId}}, lib/reminder-blocks.ts), and
// Janet in chat ("what's still unchecked for Panama?").

import { z } from "zod/v4";
import { listAllPages } from "../list-all";
import { departureMessage } from "../trip-prep";
import { flightText, hotelText, wallClock } from "../reminder-content";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

async function getRow(ctx: OpContext, model: string, id: string, what: string): Promise<any> {
  const { data } = await ctx.client.models[model].get({ id });
  if (!data) throw new OpError(`No ${what} ${id}`);
  return data;
}

export const getTripChecklistStatus = defineOp({
  name: "get_trip_checklist_status",
  domain: "trips",
  access: "read",
  description:
    "What's still unchecked on a trip's checklists (packing, prep), grouped by list. `text` is the 'last look before leaving' message, ready to send as is (capped at maxItems, with '…and N more'); `lead` adds 'you leave in about …'.",
  input: z.object({
    tripId: z.string(),
    maxItems: z.number().int().min(1).max(100).optional().describe("Items shown in `text` (default 15)"),
    lead: z.string().optional().describe("How long until leaving, e.g. '5 hours' (a reminder before a trip fills it in)"),
  }),
  output: z.object({
    trip: z.object({ id: z.string(), name: z.string(), startDate: z.string().nullable() }),
    lists: z.array(z.object({ name: z.string(), open: z.array(z.string()), done: z.number() })),
    openCount: z.number(),
    text: z.string(),
  }),
  async run(ctx, input) {
    const trip = await getRow(ctx, "homeTrip", input.tripId, "trip");
    const lists = (await listAllPages<any>(ctx.client.models.homeChecklist, { filter: { entityType: { eq: "TRIP" }, entityId: { eq: trip.id } } }))
      .filter((l) => l.isArchived !== true)
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const withItems = await Promise.all(
      lists.map(async (l) => ({
        name: l.name as string,
        items: (await listAllPages<any>(ctx.client.models.homeChecklistItem, { filter: { checklistId: { eq: l.id } } })).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
      })),
    );
    const out = withItems.map((l) => ({ name: l.name, open: l.items.filter((i) => !i.isDone).map((i) => String(i.text)), done: l.items.filter((i) => i.isDone).length }));
    return {
      trip: { id: trip.id, name: trip.name, startDate: trip.startDate ?? null },
      lists: out,
      openCount: out.reduce((n, l) => n + l.open.length, 0),
      text: departureMessage(trip.name, withItems, input.maxItems ?? 15, input.lead?.trim() || null),
    };
  },
});

export const getFlightBrief = defineOp({
  name: "get_flight_brief",
  domain: "trips",
  access: "read",
  description: "One flight (a trip leg): times (local where it departs / lands), confirmation, notes, and a check-in nudge for an airline flight. `text` is ready to send as is.",
  input: z.object({ legId: z.string() }),
  output: z.object({ legId: z.string(), tripId: z.string(), tripName: z.string(), title: z.string(), departs: z.string(), arrives: z.string().nullable(), confirmationCode: z.string().nullable(), text: z.string() }),
  async run(ctx, input) {
    const leg = await getRow(ctx, "homeTripLeg", input.legId, "trip leg");
    const trip = await getRow(ctx, "homeTrip", leg.tripId, "trip");
    const { title, text } = flightText(leg, trip.name);
    return { legId: leg.id, tripId: trip.id, tripName: trip.name, title, departs: wallClock(leg.departAt), arrives: leg.arriveAt ? wallClock(leg.arriveAt) : null, confirmationCode: leg.confirmationCode ?? null, text };
  },
});

export const getHotelBrief = defineOp({
  name: "get_hotel_brief",
  domain: "trips",
  access: "read",
  description: "One hotel (or other) reservation on a trip: check-in / check-out (local), where, confirmation, notes. `text` is ready to send as is.",
  input: z.object({ reservationId: z.string() }),
  output: z.object({ reservationId: z.string(), tripId: z.string(), tripName: z.string(), title: z.string(), checkIn: z.string(), checkOut: z.string().nullable(), confirmationCode: z.string().nullable(), text: z.string() }),
  async run(ctx, input) {
    const res = await getRow(ctx, "homeTripReservation", input.reservationId, "reservation");
    const trip = await getRow(ctx, "homeTrip", res.tripId, "trip");
    const { title, text } = hotelText(res, trip.name);
    return { reservationId: res.id, tripId: trip.id, tripName: trip.name, title, checkIn: wallClock(res.startAt), checkOut: res.endAt ? wallClock(res.endAt) : null, confirmationCode: res.confirmationCode ?? null, text };
  },
});

export const tripBriefOps = [getTripChecklistStatus, getFlightBrief, getHotelBrief] as const;
