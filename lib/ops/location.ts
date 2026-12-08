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
import {
  EMPTY_STATE,
  MAX_RADIUS_METERS,
  MIN_RADIUS_METERS,
  PLACE_KINDS,
  VISIT_DAYS,
  applyReport,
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

export const reportLocation = defineOp({
  name: "report_location",
  domain: "location",
  access: "write",
  description:
    "The Home Hub phone app reporting the caller's own location: geofence crossings and/or the latest position. Only for the app; nobody can report someone else's location.",
  input: z.object({ crossings: z.array(Crossing).max(50).optional(), position: PositionIn.nullable().optional() }),
  output: z.object({
    sharing: z.boolean(),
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
    if (row?.sharing === "PAUSED") return { sharing: false, placeId: null, placeName: null, visits: [] };

    const nowIso = new Date().toISOString();
    // A phone's clock can run ahead: nothing is later than now.
    const clamp = (at: string) => (Number.isNaN(Date.parse(at)) ? nowIso : new Date(Math.min(Date.parse(at), Date.now())).toISOString());
    const crossings = (input.crossings ?? []).map((c) => ({ ...c, at: clamp(c.at) }));
    const position = input.position ? { ...input.position, at: clamp(input.position.at) } : null;

    const { state, visits } = applyReport(stateOf(row), { crossings, position }, places);
    const newer = position && (!row?.positionAt || position.at >= row.positionAt);
    await putLocationRow(ctx, me.id, !!row, {
      sharing: "ON",
      ...state,
      ...(newer ? { latitude: position.latitude, longitude: position.longitude, accuracyMeters: position.accuracy ?? null, positionAt: position.at } : {}),
      reportedAt: nowIso,
    });
    await saveVisits(ctx, me.id, visits);
    return { sharing: true, placeId: state.placeId, placeName: state.placeName, visits };
  },
});

export const setLocationSharing = defineOp({
  name: "set_location_sharing",
  domain: "location",
  access: "write",
  description:
    "Turns the caller's own location sharing on or off. Off (paused) forgets where they are now and their last position; their past visits expire on their own.",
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
      : { sharing: "PAUSED", ...EMPTY_STATE, latitude: null, longitude: null, accuracyMeters: null, positionAt: null };
    await putLocationRow(ctx, me.id, !!row, fields);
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

export const locationOps = [listPlaces, savePlace, deletePlace, reportLocation, setLocationSharing, whereIs] as const;
