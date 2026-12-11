// Location (docs/location.md): places, where each person is now, and their
// arrivals / departures. The phone reports through report_location
// (mobile/lib/location-tracking.ts); everyone reads through where_is, which
// is private to the household: never in a group chat. Only the latest
// position is stored, overwritten on every report (no trail). Rules are
// lib/location.ts.

import { z } from "zod/v4";
import { getHouseholdTimezone } from "../household-settings";
import { isHouseholdMember } from "../household";
import { listAllPages } from "../list-all";
import { zonedMidnight } from "../week-sections";
import {
  EMPTY_STATE,
  MAX_RADIUS_METERS,
  MIN_RADIUS_METERS,
  PLACE_KINDS,
  TRAIL_DAYS,
  VISIT_DAYS,
  applyReport,
  pointNear,
  trailKm,
  trailToKeep,
  batteryUsage,
  LOCATION_LOG_DAYS,
  clockText,
  mapsLink,
  placeRadius,
  whereText,
  type LocationState,
  type Visit,
} from "../location";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

const Place = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string().nullable(),
  latitude: z.number(),
  longitude: z.number(),
  radiusMeters: z.number(),
  address: z.string().nullable(),
  notes: z.string().nullable(),
});

function placeOut(p: any): z.input<typeof Place> {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind ?? null,
    latitude: p.latitude,
    longitude: p.longitude,
    radiusMeters: placeRadius(p),
    address: p.address ?? null,
    notes: p.notes ?? null,
  };
}

async function loadPlaces(ctx: OpContext): Promise<any[]> {
  const rows = await listAllPages<any>(ctx.client.models.homePlace);
  return rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

async function loadPeople(ctx: OpContext): Promise<any[]> {
  return listAllPages<any>(ctx.client.models.homePerson);
}

function personByName(all: any[], name?: string | null): any | null {
  const q = String(name ?? "").trim().toLowerCase();
  if (!q) return null;
  const first = (p: any) => String(p.name ?? "").toLowerCase().split(/\s+/)[0];
  return all.find((p) => p.id === name) ?? all.find((p) => String(p.name ?? "").toLowerCase() === q) ?? all.find((p) => first(p) === q) ?? null;
}

/** The person calling: the verified login (web / phone), else the named sender (Janet in a DM, the API). */
function callerOf(ctx: OpContext, all: any[]): any | null {
  if (ctx.actor.username) return all.find((p) => p.cognitoUsername === ctx.actor.username) ?? null;
  return personByName(all, ctx.actor.personName);
}

function noGroupChat(ctx: OpContext) {
  if (ctx.actor.groupChat) throw new OpError("Where people are is private: ask me in a direct message.");
}

function stateOf(row: any | null): LocationState {
  if (!row) return { ...EMPTY_STATE };
  return {
    placeId: row.placeId ?? null,
    placeName: row.placeName ?? null,
    arrivedAt: row.arrivedAt ?? null,
    lastPlaceId: row.lastPlaceId ?? null,
    lastPlaceName: row.lastPlaceName ?? null,
    leftAt: row.leftAt ?? null,
  };
}

async function getLocationRow(ctx: OpContext, personId: string): Promise<any | null> {
  const { data } = await ctx.client.models.homePersonLocation.get({ id: personId });
  return data ?? null;
}

async function putLocationRow(ctx: OpContext, personId: string, exists: boolean, fields: Record<string, unknown>) {
  const m = ctx.client.models.homePersonLocation;
  const { errors } = exists ? await m.update({ id: personId, ...fields }) : await m.create({ id: personId, personId, ...fields });
  if (errors?.length) throw new OpError(`Couldn't save the location: ${errors[0].message}`);
}

/** A person's visits since `sinceIso`, newest first (the personId + at index). */
async function loadVisits(ctx: OpContext, personId: string, sinceIso: string): Promise<{ placeId: string; placeName: string; kind: string; at: string }[]> {
  const client = ctx.client;
  let rows: any[] = [];
  if (typeof client.graphql !== "function") {
    // A fake client in tests has no graphql: list the model and filter.
    rows = (await listAllPages<any>(client.models.homeLocationEvent)).filter((r) => r.personId === personId && r.at >= sinceIso);
  } else {
    const query = `query Q($personId: String!, $at: ModelStringKeyConditionInput, $nextToken: String) {
      listHomeLocationEventByPersonIdAndAt(personId: $personId, at: $at, sortDirection: DESC, limit: 200, nextToken: $nextToken) { items { placeId placeName kind at } nextToken }
    }`;
    let nextToken: string | null = null;
    do {
      const res: any = await client.graphql({ query, variables: { personId, at: { ge: sinceIso }, nextToken } });
      const conn = res?.data?.listHomeLocationEventByPersonIdAndAt;
      rows.push(...(conn?.items ?? []));
      nextToken = conn?.nextToken ?? null;
    } while (nextToken && rows.length < 1000);
  }
  return rows
    .map((r) => ({ placeId: r.placeId, placeName: r.placeName ?? "", kind: r.kind ?? "ENTER", at: r.at }))
    .sort((a, b) => b.at.localeCompare(a.at));
}

async function saveVisits(ctx: OpContext, personId: string, visits: Visit[]) {
  for (const v of visits) {
    const expiresAt = Math.floor(Date.parse(v.at) / 1000) + VISIT_DAYS * 86400;
    await ctx.client.models.homeLocationEvent.create({ personId, placeId: v.placeId, placeName: v.placeName, kind: v.kind, at: v.at, expiresAt });
  }
}

type TrailPoint = { id?: string; at: string; latitude: number; longitude: number; accuracyMeters: number | null };

/** A person's trail points in [fromIso, toIso), oldest first (the personId + at index). */
async function loadTrail(ctx: OpContext, personId: string, fromIso: string, toIso: string): Promise<TrailPoint[]> {
  const client = ctx.client;
  let rows: any[] = [];
  if (typeof client.graphql !== "function") {
    rows = (await listAllPages<any>(client.models.homeLocationPoint)).filter((r) => r.personId === personId && r.at >= fromIso && r.at < toIso);
  } else {
    const query = `query Q($personId: String!, $at: ModelStringKeyConditionInput, $nextToken: String) {
      listHomeLocationPointByPersonIdAndAt(personId: $personId, at: $at, sortDirection: ASC, limit: 1000, nextToken: $nextToken) { items { id at latitude longitude accuracyMeters } nextToken }
    }`;
    let nextToken: string | null = null;
    do {
      const res: any = await client.graphql({ query, variables: { personId, at: { between: [fromIso, toIso] }, nextToken } });
      const conn = res?.data?.listHomeLocationPointByPersonIdAndAt;
      rows.push(...(conn?.items ?? []));
      nextToken = conn?.nextToken ?? null;
    } while (nextToken && rows.length < 20000);
    rows = rows.filter((r) => r.at < toIso);
  }
  return rows
    .map((r) => ({ id: r.id, at: r.at, latitude: r.latitude, longitude: r.longitude, accuracyMeters: r.accuracyMeters ?? null }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** Deletes a person's whole trail. */
async function deleteTrail(ctx: OpContext, personId: string): Promise<number> {
  const points = await loadTrail(ctx, personId, "2000-01-01T00:00:00Z", "2999-01-01T00:00:00Z");
  for (let i = 0; i < points.length; i += 25) {
    await Promise.all(points.slice(i, i + 25).map((p) => ctx.client.models.homeLocationPoint.delete({ id: p.id })));
  }
  return points.length;
}

// ── Places ──────────────────────────────────────────────────────────────────

export const listPlaces = defineOp({
  name: "list_places",
  domain: "location",
  access: "read",
  description:
    "The household's saved places (home, work, daycare, stores, gym…): name, kind, center and radius. The phones notice arriving at and leaving these. Use where_is for where people are.",
  input: z.object({}),
  output: z.object({ places: z.array(Place) }),
  async run(ctx) {
    return { places: (await loadPlaces(ctx)).map(placeOut) };
  },
});

export const savePlace = defineOp({
  name: "save_place",
  domain: "location",
  access: "write",
  description:
    "Adds or changes a saved place (a circle around a point) the phones watch for arrivals and departures: home, work, daycare, a store, the gym. Give the coordinates (e.g. from the person's current position or an address lookup) and a radius in meters (default 150; bigger for a large site, smaller for a shop in a strip mall).",
  input: z.object({
    id: z.string().optional().describe("The place to change; leave out to add one."),
    name: z.string().min(1).optional(),
    kind: z.enum(PLACE_KINDS).nullable().optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    radiusMeters: z.number().int().min(MIN_RADIUS_METERS).max(MAX_RADIUS_METERS).nullable().optional(),
    address: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
  }),
  output: z.object({ place: Place }),
  async run(ctx, input) {
    const m = ctx.client.models.homePlace;
    const { id, ...fields } = input;
    const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    if (typeof patch.name === "string") patch.name = patch.name.trim();
    let res: any;
    if (id) {
      res = await m.update({ id, ...patch });
    } else {
      if (!input.name || input.latitude == null || input.longitude == null) throw new OpError("A new place needs a name, latitude and longitude.");
      res = await m.create(patch);
    }
    if (res.errors?.length || !res.data) throw new OpError(`Couldn't save the place: ${res.errors?.[0]?.message ?? "not found"}`);
    return { place: placeOut(res.data) };
  },
});

export const deletePlace = defineOp({
  name: "delete_place",
  domain: "location",
  access: "write",
  description: "Removes a saved place. Its past visits stay until they expire; anyone there is moved to 'away'.",
  input: z.object({ id: z.string() }),
  output: z.object({ deleted: z.boolean() }),
  async run(ctx, { id }) {
    const { data } = await ctx.client.models.homePlace.delete({ id });
    // Nobody can be at a place that's gone.
    const rows = await listAllPages<any>(ctx.client.models.homePersonLocation);
    for (const r of rows.filter((r) => r.placeId === id)) {
      await ctx.client.models.homePersonLocation.update({ id: r.id, placeId: null, placeName: null, arrivedAt: null, lastPlaceId: id, lastPlaceName: r.placeName, leftAt: new Date().toISOString() });
    }
    return { deleted: !!data };
  },
});

// ── Reports from the phone ────────────────────────────────────────────────

const Crossing = z.object({ placeId: z.string(), kind: z.enum(["ENTER", "EXIT"]), at: z.string() });
const PositionIn = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().nullable().optional(),
  at: z.string(),
});

const Diag = z.object({
  mode: z.string().max(20).optional(),
  trigger: z.string().max(20).optional(),
  batteryLevel: z.number().min(0).max(1).nullable().optional(),
  batteryState: z.string().max(20).nullable().optional(),
  lowPowerMode: z.boolean().nullable().optional(),
  fixes: z.number().int().min(0).optional(),
  appVersion: z.string().max(40).nullable().optional(),
  permission: z.string().max(20).nullable().optional(),
  appState: z.string().max(20).nullable().optional(),
  updatesRunning: z.boolean().nullable().optional(),
});

/** Logs one report's diagnostics (best effort: a report never fails over its log). */
async function saveLog(ctx: OpContext, personId: string, diag: z.infer<typeof Diag>, trailPoints: number): Promise<void> {
  try {
    const now = Date.now();
    await ctx.client.models.homeLocationLog.create({
      personId,
      at: new Date(now).toISOString(),
      mode: diag.mode ?? null,
      trigger: diag.trigger ?? null,
      batteryLevel: diag.batteryLevel ?? null,
      batteryState: diag.batteryState ?? null,
      lowPowerMode: diag.lowPowerMode ?? null,
      fixes: diag.fixes ?? null,
      trailPoints,
      appVersion: diag.appVersion ?? null,
      permission: diag.permission ?? null,
      appState: diag.appState ?? null,
      updatesRunning: diag.updatesRunning ?? null,
      expiresAt: Math.floor(now / 1000) + LOCATION_LOG_DAYS * 86400,
    });
  } catch (e) {
    console.warn("[location] log not saved:", e);
  }
}

/** A person's report logs since `sinceIso`, oldest first (the personId + at index). */
async function loadLogs(ctx: OpContext, personId: string, sinceIso: string): Promise<any[]> {
  const client = ctx.client;
  if (typeof client.graphql !== "function") {
    return (await listAllPages<any>(client.models.homeLocationLog)).filter((r) => r.personId === personId && r.at >= sinceIso).sort((a, b) => a.at.localeCompare(b.at));
  }
  const query = `query Q($personId: String!, $at: ModelStringKeyConditionInput, $nextToken: String) {
    listHomeLocationLogByPersonIdAndAt(personId: $personId, at: $at, sortDirection: ASC, limit: 1000, nextToken: $nextToken) { items { at mode trigger batteryLevel batteryState lowPowerMode fixes trailPoints appVersion permission appState updatesRunning } nextToken }
  }`;
  const rows: any[] = [];
  let nextToken: string | null = null;
  do {
    const res: any = await client.graphql({ query, variables: { personId, at: { ge: sinceIso }, nextToken } });
    const conn = res?.data?.listHomeLocationLogByPersonIdAndAt;
    rows.push(...(conn?.items ?? []));
    nextToken = conn?.nextToken ?? null;
  } while (nextToken && rows.length < 20000);
  return rows;
}

export const reportLocation = defineOp({
  name: "report_location",
  domain: "location",
  access: "write",
  description:
    "The Home Hub phone app reporting the caller's own location: geofence crossings, the latest position and, when they keep a trail, every position since the last report. Only for the app; nobody can report someone else's location.",
  input: z.object({
    crossings: z.array(Crossing).max(50).optional(),
    position: PositionIn.nullable().optional(),
    trail: z.array(PositionIn).max(1000).optional().describe("Every position since the last report, kept only when the person keeps a trail"),
    diag: Diag.optional().describe("How the phone is collecting and its battery, logged for get_location_log"),
  }),
  output: z.object({
    sharing: z.boolean(),
    trailDays: z.number().describe("How long the person's trail is kept; 0 = no trail (the phone stops collecting it)"),
    placeId: z.string().nullable(),
    placeName: z.string().nullable(),
    visits: z.array(z.object({ placeId: z.string(), placeName: z.string(), kind: z.string(), at: z.string() })),
  }),
  async run(ctx, input) {
    if (!ctx.actor.username) throw new OpError("Only the Home Hub app can report a location, for the person signed in.");
    const [people, places] = await Promise.all([loadPeople(ctx), loadPlaces(ctx)]);
    const me = callerOf(ctx, people);
    if (!me) throw new OpError("Your login isn't linked to a person in the household.");
    const row = await getLocationRow(ctx, me.id);
    if (row?.sharing === "PAUSED") return { sharing: false, trailDays: 0, placeId: null, placeName: null, visits: [] };
    const trailDays = row?.trailDays ?? 0;

    const nowIso = new Date().toISOString();
    // A phone's clock can run ahead: nothing is later than now.
    const clamp = (at: string) => (Number.isNaN(Date.parse(at)) ? nowIso : new Date(Math.min(Date.parse(at), Date.now())).toISOString());
    const crossings = (input.crossings ?? []).map((c) => ({ ...c, at: clamp(c.at) }));
    const position = input.position ? { ...input.position, at: clamp(input.position.at) } : null;

    const { state, visits } = applyReport(stateOf(row), { crossings, position }, places);
    const newer = position && (!row?.positionAt || position.at >= row.positionAt);
    const keep = trailDays > 0 ? trailToKeep([...(input.trail ?? []), ...(position ? [position] : [])].map((p) => ({ ...p, at: clamp(p.at) })), row?.trailAt ?? null) : [];
    await putLocationRow(ctx, me.id, !!row, {
      sharing: "ON",
      ...state,
      ...(newer ? { latitude: position.latitude, longitude: position.longitude, accuracyMeters: position.accuracy ?? null, positionAt: position.at } : {}),
      ...(keep.length ? { trailAt: keep[keep.length - 1].at } : {}),
      reportedAt: nowIso,
    });
    await saveVisits(ctx, me.id, visits);
    for (let i = 0; i < keep.length; i += 25) {
      await Promise.all(
        keep.slice(i, i + 25).map((p) =>
          ctx.client.models.homeLocationPoint.create({
            personId: me.id,
            at: p.at,
            latitude: p.latitude,
            longitude: p.longitude,
            accuracyMeters: p.accuracy ?? null,
            expiresAt: Math.floor(Date.parse(p.at) / 1000) + trailDays * 86400,
          }),
        ),
      );
    }
    if (input.diag) await saveLog(ctx, me.id, input.diag, keep.length);
    return { sharing: true, trailDays, placeId: state.placeId, placeName: state.placeName, visits };
  },
});

export const setLocationSharing = defineOp({
  name: "set_location_sharing",
  domain: "location",
  access: "write",
  description:
    "Turns the caller's own location sharing on or off. Off (paused) forgets where they are now, their last position and their trail; their past visits expire on their own.",
  input: z.object({ sharing: z.boolean() }),
  output: z.object({ sharing: z.boolean() }),
  async run(ctx, { sharing }) {
    noGroupChat(ctx);
    const people = await loadPeople(ctx);
    const me = callerOf(ctx, people);
    if (!me) throw new OpError("I can't tell who's asking.");
    const row = await getLocationRow(ctx, me.id);
    const fields = sharing
      ? { sharing: "ON" }
      : { sharing: "PAUSED", ...EMPTY_STATE, latitude: null, longitude: null, accuracyMeters: null, positionAt: null, trailAt: null };
    await putLocationRow(ctx, me.id, !!row, fields);
    if (!sharing) await deleteTrail(ctx, me.id);
    return { sharing };
  },
});

// ── Where people are ─────────────────────────────────────────────────────

const PersonWhere = z.object({
  personId: z.string(),
  name: z.string(),
  sharing: z.enum(["ON", "PAUSED", "NEVER"]),
  text: z.string().describe("One line: 'At Work since 9:02 AM', 'Left Work at 5:42 PM (12 min ago) · last update 3 min ago'"),
  placeId: z.string().nullable(),
  placeName: z.string().nullable(),
  arrivedAt: z.string().nullable(),
  lastPlaceName: z.string().nullable(),
  leftAt: z.string().nullable(),
  position: z
    .object({ latitude: z.number(), longitude: z.number(), accuracyMeters: z.number().nullable(), at: z.string(), mapsUrl: z.string() })
    .nullable(),
  reportedAt: z.string().nullable(),
  trailDays: z.number().describe("How long their trail is kept (get_location_trail); 0 = no trail"),
  visits: z
    .array(z.object({ placeName: z.string(), kind: z.string(), at: z.string(), time: z.string() }))
    .optional()
    .describe("Arrivals and departures, newest first (when one person is asked about)"),
});

export const whereIs = defineOp({
  name: "where_is",
  domain: "location",
  access: "read",
  description:
    "Where the household's people are now, from their phones: the saved place they're at and since when, or the last place they left and when ('left work at 5:42 PM'), with their latest position and how old it is. Answers 'where's Gennaro?', 'did Cris leave work?', 'is anyone home?', 'when did he get to the gym?'. Ask about one person to also get their arrivals and departures for the last `days` days. Private to the household: never answered in a group chat. Someone who paused sharing shows as not sharing.",
  input: z.object({
    personName: z.string().optional().describe("One person (name or first name); leave out for everyone."),
    days: z.number().int().min(1).max(VISIT_DAYS).optional().describe("With personName: how many days of arrivals / departures. Default 1 (today and since this time yesterday)."),
  }),
  output: z.object({ timeZone: z.string(), people: z.array(PersonWhere) }),
  async run(ctx, input) {
    noGroupChat(ctx);
    const [people, rows, timeZone] = await Promise.all([loadPeople(ctx), listAllPages<any>(ctx.client.models.homePersonLocation), getHouseholdTimezone(ctx.client)]);
    const byPerson = new Map(rows.map((r) => [r.personId ?? r.id, r]));
    let who = people.filter((p) => isHouseholdMember(p) && (p.cognitoUsername || byPerson.has(p.id)));
    if (input.personName) {
      const p = personByName(people, input.personName);
      if (!p) throw new OpError(`I don't know who ${input.personName} is.`);
      who = [p];
    }
    const now = new Date();
    const out = await Promise.all(
      who.map(async (p) => {
        const row = byPerson.get(p.id) ?? null;
        const sharing: "ON" | "PAUSED" | "NEVER" = !row ? "NEVER" : row.sharing === "PAUSED" ? "PAUSED" : "ON";
        const state = stateOf(sharing === "ON" ? row : null);
        const position =
          sharing === "ON" && row?.latitude != null && row?.longitude != null && row?.positionAt
            ? { latitude: row.latitude, longitude: row.longitude, accuracyMeters: row.accuracyMeters ?? null, at: row.positionAt, mapsUrl: mapsLink(row, p.name) }
            : null;
        const text = sharing === "NEVER" ? "Hasn't turned on location sharing in the app" : whereText({ ...state, positionAt: row?.positionAt, sharing: row?.sharing }, now, timeZone);
        const base = {
          personId: p.id,
          name: p.name ?? "",
          sharing,
          text,
          placeId: state.placeId,
          placeName: state.placeName,
          arrivedAt: state.arrivedAt,
          lastPlaceName: state.lastPlaceName,
          leftAt: state.leftAt,
          position,
          reportedAt: row?.reportedAt ?? null,
          trailDays: sharing === "ON" ? (row?.trailDays ?? 0) : 0,
        };
        if (!input.personName || sharing !== "ON") return base;
        const since = new Date(now.getTime() - (input.days ?? 1) * 86400000).toISOString();
        const visits = (await loadVisits(ctx, p.id, since)).map((v) => ({ placeName: v.placeName, kind: v.kind, at: v.at, time: clockText(v.at, now, timeZone) }));
        return { ...base, visits };
      }),
    );
    return { timeZone, people: out };
  },
});

export const setLocationTrail = defineOp({
  name: "set_location_trail",
  domain: "location",
  access: "write",
  description:
    "Sets how long the caller's own location trail (every position their phone reports) is kept: 7, 30 or 90 days, or 0 for no trail, which deletes the trail kept so far. Only for the caller; it's off until they turn it on.",
  input: z.object({ days: z.union([z.literal(0), z.literal(7), z.literal(30), z.literal(90)]).describe(`One of ${TRAIL_DAYS.join(", ")}`) }),
  output: z.object({ trailDays: z.number(), deleted: z.number() }),
  async run(ctx, { days }) {
    noGroupChat(ctx);
    const people = await loadPeople(ctx);
    const me = callerOf(ctx, people);
    if (!me) throw new OpError("I can't tell who's asking.");
    const row = await getLocationRow(ctx, me.id);
    await putLocationRow(ctx, me.id, !!row, { trailDays: days, ...(days ? {} : { trailAt: null }), ...(row ? {} : { sharing: "ON" }) });
    const deleted = days ? 0 : await deleteTrail(ctx, me.id);
    return { trailDays: days, deleted };
  },
});

const Near = z.object({
  placeName: z.string().nullable(),
  at: z.string().nullable(),
  time: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  mapsUrl: z.string().nullable(),
  text: z.string(),
});

export const getLocationTrail = defineOp({
  name: "get_location_trail",
  domain: "location",
  access: "read",
  description:
    "One person's day from their location trail (only if they keep one): the route as positions, the places they arrived at / left, and the distance covered. With `at`, also where they were around that moment ('where was Gennaro at 3pm?': the place they were at, else the closest position with a maps link). Private to the household: never in a group chat.",
  input: z.object({
    personName: z.string().describe("Name or first name"),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD in the household's time zone; default today (or the day of `at`)"),
    at: z.string().optional().describe("An ISO time to answer 'where were they at …'"),
  }),
  output: z.object({
    personId: z.string(),
    name: z.string(),
    day: z.string(),
    trailDays: z.number().describe("0 = they don't keep a trail: only visits are known"),
    points: z.array(z.object({ at: z.string(), latitude: z.number(), longitude: z.number(), accuracyMeters: z.number().nullable() })),
    visits: z.array(z.object({ placeName: z.string(), kind: z.string(), at: z.string(), time: z.string(), latitude: z.number().nullable(), longitude: z.number().nullable() })),
    km: z.number(),
    timeZone: z.string(),
    near: Near.nullable(),
  }),
  async run(ctx, input) {
    noGroupChat(ctx);
    const [people, rows, timeZone, places] = await Promise.all([loadPeople(ctx), listAllPages<any>(ctx.client.models.homePersonLocation), getHouseholdTimezone(ctx.client), loadPlaces(ctx)]);
    const placeById = new Map(places.map((pl) => [pl.id, pl]));
    const p = personByName(people, input.personName);
    if (!p) throw new OpError(`I don't know who ${input.personName} is.`);
    const row = rows.find((r) => (r.personId ?? r.id) === p.id) ?? null;
    const now = new Date();
    const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    const day = input.day ?? localDay(input.at && !Number.isNaN(Date.parse(input.at)) ? new Date(input.at) : now);
    const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
    const from = zonedMidnight(day, timeZone).toISOString();
    const to = zonedMidnight(next, timeZone).toISOString();
    const sharing = !!row && row.sharing !== "PAUSED";
    const trailDays = sharing ? (row?.trailDays ?? 0) : 0;
    const points = trailDays ? (await loadTrail(ctx, p.id, from, to)).map(({ id, ...rest }) => (void id, rest)) : [];
    // Visits from the day before too, to know where they were at its start.
    const allVisits = sharing ? await loadVisits(ctx, p.id, new Date(Date.parse(from) - 86400000).toISOString()) : [];
    const visits = allVisits
      .filter((v) => v.at >= from && v.at < to)
      .reverse()
      .map((v) => ({
        placeName: v.placeName,
        kind: v.kind,
        at: v.at,
        time: clockText(v.at, now, timeZone),
        latitude: placeById.get(v.placeId)?.latitude ?? null,
        longitude: placeById.get(v.placeId)?.longitude ?? null,
      }));

    let near: z.input<typeof Near> | null = null;
    if (input.at && !Number.isNaN(Date.parse(input.at)) && sharing) {
      const at = new Date(input.at).toISOString();
      // The latest crossing at or before then says whether they were at a place.
      const last = allVisits.find((v) => v.at <= at);
      const pt = pointNear(points, at);
      if (last?.kind === "ENTER") {
        near = { placeName: last.placeName, at: last.at, time: clockText(last.at, now, timeZone), latitude: null, longitude: null, mapsUrl: null, text: `At ${last.placeName} (arrived ${clockText(last.at, now, timeZone)})` };
      } else if (pt) {
        near = { placeName: null, at: pt.at, time: clockText(pt.at, now, timeZone), latitude: pt.latitude, longitude: pt.longitude, mapsUrl: mapsLink(pt, p.name), text: `Away from saved places; position at ${clockText(pt.at, now, timeZone)}` };
      } else if (last) {
        near = { placeName: null, at: last.at, time: clockText(last.at, now, timeZone), latitude: null, longitude: null, mapsUrl: null, text: `Away: had left ${last.placeName} at ${clockText(last.at, now, timeZone)}` };
      } else {
        near = { placeName: null, at: null, time: null, latitude: null, longitude: null, mapsUrl: null, text: "Nothing recorded around then" };
      }
    }
    return { personId: p.id, name: p.name ?? "", day, trailDays, points, visits, km: trailKm(points), timeZone, near };
  },
});

export const getLocationLog = defineOp({
  name: "get_location_log",
  domain: "location",
  access: "read",
  description:
    "What location tracking costs on a person's phone: one row per report from their phone (collection mode rough / place / moving, battery level and charging, Low Power Mode, fixes received, iOS permission always / whenInUse, whether the app was open and the updates running) for the last days, and per mode the battery used per hour while unplugged and fixes per hour. Battery levels need an app build with battery support (null before). Private to the household: never in a group chat.",
  input: z.object({
    personName: z.string().optional().describe("Name or first name; default the caller"),
    days: z.number().int().min(1).max(LOCATION_LOG_DAYS).optional().describe("How many days back; default 2"),
    rows: z.boolean().optional().describe("Also return every row (default true)"),
  }),
  output: z.object({
    name: z.string(),
    since: z.string(),
    reports: z.number(),
    byMode: z.array(z.object({ mode: z.string(), hours: z.number(), batteryPercent: z.number(), percentPerHour: z.number().nullable(), fixes: z.number(), fixesPerHour: z.number().nullable() })),
    rows: z.array(
      z.object({
        at: z.string(),
        time: z.string(),
        mode: z.string().nullable(),
        trigger: z.string().nullable(),
        batteryPercent: z.number().nullable(),
        batteryState: z.string().nullable(),
        lowPowerMode: z.boolean().nullable(),
        fixes: z.number().nullable(),
        trailPoints: z.number().nullable(),
        appVersion: z.string().nullable(),
        permission: z.string().nullable(),
        appState: z.string().nullable(),
        updatesRunning: z.boolean().nullable(),
      }),
    ),
  }),
  async run(ctx, input) {
    noGroupChat(ctx);
    const [people, timeZone] = await Promise.all([loadPeople(ctx), getHouseholdTimezone(ctx.client)]);
    const p = input.personName ? personByName(people, input.personName) : callerOf(ctx, people);
    if (!p) throw new OpError(input.personName ? `I don't know who ${input.personName} is.` : "Say whose log (personName).");
    const now = new Date();
    const since = new Date(now.getTime() - (input.days ?? 2) * 86400000).toISOString();
    const logs = await loadLogs(ctx, p.id, since);
    return {
      name: p.name ?? "",
      since,
      reports: logs.length,
      byMode: batteryUsage(logs),
      rows:
        input.rows === false
          ? []
          : logs.map((r) => ({
              at: r.at,
              time: clockText(r.at, now, timeZone),
              mode: r.mode ?? null,
              trigger: r.trigger ?? null,
              batteryPercent: r.batteryLevel == null ? null : Math.round(r.batteryLevel * 100),
              batteryState: r.batteryState ?? null,
              lowPowerMode: r.lowPowerMode ?? null,
              fixes: r.fixes ?? null,
              trailPoints: r.trailPoints ?? null,
              appVersion: r.appVersion ?? null,
              permission: r.permission ?? null,
              appState: r.appState ?? null,
              updatesRunning: r.updatesRunning ?? null,
            })),
    };
  },
});

export const locationOps = [listPlaces, savePlace, deletePlace, reportLocation, setLocationSharing, setLocationTrail, getLocationTrail, getLocationLog, whereIs] as const;
