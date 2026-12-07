// Calendar events: create and update for every surface (web and phone through
// callOp, Janet, the API). One set of rules:
// - a title, a valid start, and an end that isn't before the start;
// - a read-only feed's event (an ICS subscription) keeps its synced fields
//   (the next sync would undo a change); who it's for, its trip and its
//   reminder are the app's own and can change;
// - only an app event picks the calendar it's written to (pushToFeedId:
//   APP_ONLY or a two-way feed; null = the feed marked for new events);
// - reminderMinutes makes (or moves, or with null removes) the event's
//   "before it starts" reminder, a homeReminder like any other.

import { z } from "zod/v4";
import { APP_ONLY, eventEditable, isTwoWayFeed } from "../calendar-feeds";
import { listAllPages } from "../list-all";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";
import { saveReminder } from "./reminders";
import { loadPeople, resolvePeopleNames } from "./tasks";

/* eslint-disable @typescript-eslint/no-explicit-any */

const Location = z.union([
  z.string().describe("A place name, kept as the city"),
  z.object({
    city: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    latitude: z.number().nullable().optional(),
    longitude: z.number().nullable().optional(),
    timezone: z.string().nullable().optional(),
    airportCode: z.string().nullable().optional(),
  }),
]);

const Fields = {
  title: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  startAt: z.string().optional().describe("ISO 8601 datetime"),
  endAt: z.string().nullable().optional().describe("ISO 8601 datetime; null or '' clears"),
  isAllDay: z.boolean().optional(),
  assignedPeople: z.array(z.string()).optional().describe("Names; 'both' = the adults; [] = a household event"),
  assignedPersonIds: z.array(z.string()).optional(),
  recurrence: z.string().nullable().optional().describe("RRULE; null or '' clears"),
  location: Location.nullable().optional(),
  url: z.string().nullable().optional(),
  tripId: z.string().nullable().optional().describe("The trip it belongs to; null or '' unlinks"),
  pushToFeedId: z.string().nullable().optional().describe("App events only: a two-way calendar's feed id, APP_ONLY, or null for the default: the calendar set for the people it's for (the baby's Baby calendar), else the general one"),
  reminderMinutes: z.number().int().min(0).max(60 * 24 * 30).nullable().optional().describe("Remind this many minutes before it starts; null removes that reminder"),
};
type Input = { eventId?: string } & { [K in keyof typeof Fields]?: z.infer<(typeof Fields)[K]> };

const SYNCED = ["title", "description", "startAt", "endAt", "isAllDay", "recurrence", "location", "url"] as const;

const EventOut = z.object({
  id: z.string(),
  title: z.string(),
  startAt: z.string(),
  endAt: z.string().nullable(),
  isAllDay: z.boolean(),
  assignedPersonIds: z.array(z.string()),
  tripId: z.string().nullable(),
  reminderId: z.string().nullable().optional(),
});
const Out = z.object({ event: EventOut });

function iso(v: string, what: string): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new OpError(`${what} "${v}" isn't a date`);
  return d.toISOString();
}

function locationValue(loc: z.infer<typeof Location> | null): Record<string, unknown> | null {
  if (loc == null) return null;
  if (typeof loc === "string") return loc.trim() ? { city: loc.trim() } : null;
  const out = Object.fromEntries(Object.entries(loc).filter(([, v]) => v != null && v !== ""));
  return Object.keys(out).length ? out : null;
}

/** The event's own "before it starts" reminder: made, moved, or removed. */
async function syncLeadReminder(ctx: OpContext, event: any, minutes: number | null): Promise<string | null> {
  const existing = (await listAllPages<any>(ctx.client.models.homeReminder, { filter: { parentId: { eq: event.id } } })).find(
    (r) => r.kind === "event" && r.scheduledAt && !r.rrule,
  );
  if (minutes == null) {
    if (existing) await ctx.client.models.homeReminder.delete({ id: existing.id });
    return null;
  }
  const at = new Date(new Date(event.startAt).getTime() - minutes * 60_000).toISOString();
  const people = (event.assignedPersonIds ?? []).filter(Boolean);
  const { reminder } = await saveReminder.run(ctx, {
    ...(existing ? { reminderId: existing.id } : {}),
    name: event.title,
    message: event.title,
    at,
    personId: people.length === 1 ? people[0] : null,
    kind: "event",
    parentType: "EVENT",
    parentId: event.id,
  } as any);
  return reminder.id;
}

async function saveEventRow(ctx: OpContext, input: Input): Promise<z.infer<typeof Out>> {
  const M = ctx.client.models;
  const before = input.eventId ? (await M.homeCalendarEvent.get({ id: input.eventId })).data : null;
  if (input.eventId && !before) throw new OpError(`No event ${input.eventId}`);
  if (!before && (!input.title?.trim() || !input.startAt)) throw new OpError("A new event needs a title and a start");

  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch.title = input.title.trim();
  if (input.description !== undefined) patch.description = input.description?.trim() || null;
  if (input.startAt !== undefined) patch.startAt = iso(input.startAt, "Start");
  if (input.endAt !== undefined) patch.endAt = input.endAt ? iso(input.endAt, "End") : null;
  if (input.isAllDay !== undefined) patch.isAllDay = input.isAllDay;
  if (input.recurrence !== undefined) patch.recurrence = input.recurrence?.trim() || null;
  if (input.location !== undefined) patch.location = locationValue(input.location);
  if (input.url !== undefined) patch.url = input.url?.trim() || null;
  if (input.tripId !== undefined) {
    if (input.tripId && !(await M.homeTrip.get({ id: input.tripId })).data) throw new OpError(`No trip ${input.tripId}`);
    patch.tripId = input.tripId || null;
  }
  if (input.assignedPeople !== undefined || input.assignedPersonIds !== undefined) {
    const people = await loadPeople(ctx);
    const ids = [...(input.assignedPersonIds ?? []), ...resolvePeopleNames(input.assignedPeople ?? [], people)];
    for (const id of ids) if (!people.some((p) => p.id === id)) throw new OpError(`No person ${id}`);
    patch.assignedPersonIds = [...new Set(ids)];
  }

  const feedId: string | null = before?.feedId ?? null;
  if (feedId && SYNCED.some((k) => k in patch)) {
    const { data: feed } = await M.homeCalendarFeed.get({ id: feedId });
    if (feed && !eventEditable({ feedId }, [feed])) {
      // Unchanged values sent back by a form are fine; a real change isn't.
      const changed = SYNCED.filter((k) => k in patch && JSON.stringify(patch[k] ?? null) !== JSON.stringify(before[k] ?? null));
      if (changed.length) throw new OpError(`"${before.title}" comes from the read-only calendar "${feed.name}": change its ${changed.join(", ")} there`);
      for (const k of SYNCED) delete patch[k];
    }
  }
  if (input.pushToFeedId !== undefined && !feedId) {
    const target = input.pushToFeedId || null;
    if (target && target !== APP_ONLY) {
      const { data: feed } = await M.homeCalendarFeed.get({ id: target });
      if (!feed || !isTwoWayFeed(feed)) throw new OpError("Events can only be written to a two-way calendar");
    }
    patch.pushToFeedId = target;
  }

  const start = (patch.startAt ?? before?.startAt) as string;
  const end = (patch.endAt !== undefined ? patch.endAt : before?.endAt) as string | null;
  if (end && new Date(end).getTime() < new Date(start).getTime()) throw new OpError("The end is before the start");

  let saved: any;
  if (before) {
    const r = Object.keys(patch).length ? await M.homeCalendarEvent.update({ id: before.id, ...patch }) : { data: before };
    if (r.errors?.length) throw new Error(r.errors[0].message);
    saved = r.data;
  } else {
    const r = await M.homeCalendarEvent.create({ isAllDay: false, assignedPersonIds: [], ...patch });
    if (r.errors?.length) throw new Error(r.errors[0].message);
    saved = r.data;
  }
  const reminderId = input.reminderMinutes !== undefined ? await syncLeadReminder(ctx, saved, input.reminderMinutes) : undefined;
  return {
    event: {
      id: saved.id,
      title: saved.title,
      startAt: saved.startAt,
      endAt: saved.endAt ?? null,
      isAllDay: !!saved.isAllDay,
      assignedPersonIds: (saved.assignedPersonIds ?? []).filter(Boolean),
      tripId: saved.tripId ?? null,
      ...(reminderId !== undefined ? { reminderId } : {}),
    },
  };
}

export const createEvent = defineOp({
  name: "create_event",
  domain: "calendar",
  access: "write",
  description:
    "Create a calendar event. location can be a place name. reminderMinutes adds a reminder that long before it starts " +
    "(to the one person it's for, else the household). tripId links it to a trip. pushToFeedId picks the calendar it's written to " +
    "(a two-way calendar or APP_ONLY; leave it out for the default, which follows who it's for: e.g. the baby's events go to the Baby calendar).",
  input: z.object({ ...Fields, title: z.string().min(1), startAt: z.string() }),
  output: Out,
  run: (ctx, input) => saveEventRow(ctx, input),
});

export const updateEvent = defineOp({
  name: "update_event",
  domain: "calendar",
  access: "write",
  description:
    "Change a calendar event by its ID; only the fields given change ('' or null clears). Events from a read-only calendar keep their " +
    "own details (change them there); who they're for, their trip and their reminder can still change. reminderMinutes null removes " +
    "the before-it-starts reminder.",
  input: z.object({ eventId: z.string(), ...Fields }),
  output: Out,
  run: (ctx, input) => saveEventRow(ctx, input),
});

export const eventOps = [createEvent, updateEvent] as const;
