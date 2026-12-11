// Doorbell / camera events from Unifi Protect, reported by Home Assistant
// (docs/cameras.md has the automation): Home Assistant calls
// record_camera_event through the external API; the op saves the event and
// (in the background on the agent Lambda, analyzeCameraEvent) samples the
// recording around it, keeps the frame that shows best what Unifi saw
// (lib/cameras.ts, pickFrame), looks for a face (the household's enrolled faces, else
// the visitors collection), saves the event and pushes a notification when
// it's worth one. Rules are lib/cameras.ts; the Rekognition / Home Assistant
// side is ctx.cameras (lib/camera-services.ts).
//
// Kept: events and snapshots 90 days; an unknown visitor's face 30 days
// unless they come back on 3 different days (then FREQUENT, kept until
// named or forgotten). Both are purged as events come in.

import { z } from "zod/v4";
import { getHouseholdTimezone } from "../household-settings";
import { isHouseholdMember } from "../household";
import { listAllPages } from "../list-all";
import {
  CAMERA_KINDS,
  cameraKind,
  cameraLabel,
  cleanAttributes,
  confirmDetection,
  labelsText,
  eventCutoff,
  eventSummary,
  faceCandidates,
  EVENT_DELAY_MS,
  FRAME_COUNT,
  frameScore,
  frameTimes,
  framesReadyIn,
  frameShowsEnough,
  findsPeople,
  personLabels,
  FREQUENT_DAYS,
  pickFrame,
  scansAllFrames,
  scoresFrames,
  type ScoredFrame,
  keepFaces,
  mergeVisitors,
  localDay,
  looksForFaces,
  monthOf,
  monthsFromTo,
  recordSighting,
  sameVisit,
  shouldNotify,
  visitorExpired,
  VISITOR_KEEP_DAYS,
  type CameraKind,
  type ImageLabel,
  type VisitorStatus,
  type Who,
  cameraEventLink,
  cameraThumbKey,
  THUMB_WIDTH,
} from "../cameras";
import type { FaceSearch, OpContext } from "./context";
import { OpError, defineOp } from "./define";
import { removeCameraEvent, removeCameraVisitor } from "./deletes";

/* eslint-disable @typescript-eslint/no-explicit-any */

const EVENT_FIELDS = "id camera cameraName area kind occurredAt month snapshotKey personId visitorId similarity faceCount problem confirmed labels haAttributes summary notified";
const EVENTS_PREFIX = "home/cameras/events/";
const VISITORS_PREFIX = "home/cameras/visitors/";
const DAY_MS = 86_400_000;

/** Events with occurredAt in [fromIso, toIso], newest first (one month-partition query at a time). */
export async function loadCameraEvents(ctx: OpContext, fromIso: string, toIso: string): Promise<any[]> {
  const client = ctx.client;
  let out: any[];
  if (typeof client.graphql !== "function") {
    // A fake client in tests has no graphql: list the model and filter.
    out = (await listAllPages<any>(client.models.homeCameraEvent)).filter((r) => r.occurredAt >= fromIso && r.occurredAt <= toIso);
  } else {
    const query = `query Q($month: String!, $occurredAt: ModelStringKeyConditionInput, $limit: Int, $nextToken: String) {
      listHomeCameraEventByMonthAndOccurredAt(month: $month, occurredAt: $occurredAt, limit: $limit, nextToken: $nextToken, sortDirection: DESC) { items { ${EVENT_FIELDS} } nextToken }
    }`;
    const perMonth = await Promise.all(
      monthsFromTo(fromIso, toIso).map(async (month) => {
        const rows: any[] = [];
        let nextToken: string | null = null;
        do {
          let res: any;
          try {
            res = await client.graphql({ query, variables: { month, occurredAt: { between: [fromIso, toIso] }, limit: 1000, nextToken } });
          } catch (e: any) {
            throw new OpError(`Couldn't read camera events: ${e?.errors?.[0]?.message ?? e?.message ?? String(e)}`);
          }
          const conn = res?.data?.listHomeCameraEventByMonthAndOccurredAt;
          rows.push(...(conn?.items ?? []));
          nextToken = conn?.nextToken ?? null;
        } while (nextToken);
        return rows;
      }),
    );
    out = perMonth.flat();
  }
  return out.sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : a.occurredAt > b.occurredAt ? -1 : 0));
}

type Person = { id: string; name: string; groups?: (string | null)[] | null; active?: boolean | null; cognitoUsername?: string | null; notifyPush?: boolean | null; mutedPushKinds?: (string | null)[] | null };

const people = (ctx: OpContext) => listAllPages<Person>(ctx.client.models.homePerson);
const visitorsOf = (ctx: OpContext) => listAllPages<any>(ctx.client.models.homeCameraVisitor);

function whoFor(e: { personId?: string | null; visitorId?: string | null }, folks: Map<string, Person>, visitors: Map<string, any>): Who {
  const p = e.personId ? folks.get(e.personId) : null;
  if (p) return { type: isHouseholdMember(p) ? "household" : "person", name: p.name };
  const v = e.visitorId ? visitors.get(e.visitorId) : null;
  if (v) return { type: "visitor", name: v.name ?? null, status: (v.status ?? "UNKNOWN") as VisitorStatus, notifyOnArrival: !!v.notifyOnArrival };
  return { type: "nobody" };
}

/** Deletes events past 90 days (with their snapshots) and unknown visitors not seen for 30. Best effort. */
export async function purgeOldCameraData(ctx: OpContext, now = new Date()): Promise<{ events: number; visitors: number }> {
  const cutoff = eventCutoff(now);
  const from = new Date(Date.parse(cutoff) - 92 * DAY_MS).toISOString();
  let events = 0;
  let visitors = 0;
  try {
    for (const e of await loadCameraEvents(ctx, from, cutoff)) {
      if (e.occurredAt < cutoff) {
        await removeCameraEvent(ctx, e);
        events++;
      }
    }
    for (const v of await visitorsOf(ctx)) {
      if (visitorExpired(v, now)) {
        await removeCameraVisitor(ctx, v);
        visitors++;
      }
    }
  } catch (err) {
    console.warn("[cameras] purge:", err);
  }
  return { events, visitors };
}

async function cameraDevice(ctx: OpContext, camera: string): Promise<{ friendlyName?: string | null; area?: string | null } | null> {
  try {
    const rows = await listAllPages<any>(ctx.client.models.homeDevice, { filter: { entityId: { eq: camera } } });
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/** Whose face it is: an enrolled one (photos) → the person; else a visitor, new or known. */
async function identify(
  ctx: OpContext,
  image: Buffer,
  day: string,
  at: string,
  searched?: FaceSearch,
): Promise<{ personId: string | null; visitor: any | null; similarity: number | null; faceFound: boolean; newlyFrequent: boolean }> {
  const cams = ctx.cameras!;
  const none = { personId: null, visitor: null, similarity: null, faceFound: false, newlyFrequent: false };
  if (!cams.searchEnrolled || !cams.searchVisitors || !cams.indexVisitor) return none;
  const enrolled = searched ?? (await cams.searchEnrolled(image));
  if (!enrolled.faceFound) return none;
  // The photos collection also holds faces from photos nobody named: the
  // first match that is someone's enrolled face counts.
  if (enrolled.matches.length) {
    const ids = new Set(enrolled.matches.map((m) => m.faceId));
    const faces = (await listAllPages<any>(ctx.client.models.homePersonFace)).filter((f) => ids.has(f.rekognitionFaceId) && f.personId);
    const best = enrolled.matches.find((m) => faces.some((f) => f.rekognitionFaceId === m.faceId));
    const face = best && faces.find((f) => f.rekognitionFaceId === best.faceId);
    if (face) return { personId: face.personId, visitor: null, similarity: best.similarity, faceFound: true, newlyFrequent: false };
  }
  const hit = await cams.searchVisitors(image);
  const all = await visitorsOf(ctx);
  const visitorHit = hit.matches.map((m) => ({ m, v: all.find((v) => (v.faceIds ?? []).includes(m.faceId)) })).find((x) => x.v);
  const visitor = visitorHit?.v ?? null;
  if (!visitor) {
    const faceId = await cams.indexVisitor(image);
    if (!faceId) return { ...none, faceFound: true };
    const { data, errors } = await ctx.client.models.homeCameraVisitor.create({
      status: "UNKNOWN",
      faceIds: [faceId],
      sightingDays: [day],
      firstSeenAt: at,
      lastSeenAt: at,
    });
    if (errors?.length) throw new Error(`homeCameraVisitor: ${errors[0].message}`);
    return { personId: null, visitor: data, similarity: null, faceFound: true, newlyFrequent: false };
  }
  const seen = recordSighting(visitor, day);
  // A replayed older event doesn't move their last sighting back.
  const lastSeenAt = visitor.lastSeenAt && visitor.lastSeenAt > at ? visitor.lastSeenAt : at;
  const patch: Record<string, unknown> = { id: visitor.id, sightingDays: seen.sightingDays, status: seen.status, lastSeenAt };
  // Another angle of their face helps the next match (unknown visitors
  // too: their faces all go when they're forgotten).
  if ((visitorHit?.m.similarity ?? 100) < 99) {
    const added = await cams.indexVisitor(image).catch(() => null);
    const { keep, drop } = keepFaces(visitor.faceIds, added);
    if (drop.length) await cams.deleteVisitorFaces(drop).catch(() => undefined);
    patch.faceIds = keep;
  }
  if (seen.becameFrequent && !visitor.photoKey && ctx.storage.storeBytes) {
    patch.photoKey = await ctx.storage.storeBytes({ data: image, contentType: "image/jpeg" }, VISITORS_PREFIX).catch(() => null);
  }
  const { data } = await ctx.client.models.homeCameraVisitor.update(patch);
  return { personId: null, visitor: data ?? { ...visitor, ...patch }, similarity: visitorHit?.m.similarity ?? null, faceFound: true, newlyFrequent: seen.becameFrequent };
}

async function notifyHousehold(ctx: OpContext, folks: Person[], title: string, body: string, eventId: string): Promise<boolean> {
  if (!ctx.cameras?.push) return false;
  const to = folks.filter((p) => isHouseholdMember(p) && p.cognitoUsername && p.notifyPush !== false && !(p.mutedPushKinds ?? []).includes("camera"));
  const tokens = new Set<string>();
  for (const p of to) {
    for (const s of await listAllPages<any>(ctx.client.models.homePushSubscription, { filter: { personId: { eq: p.id } } })) if (s.expoPushToken) tokens.add(s.expoPushToken);
  }
  if (!tokens.size) return false;
  await ctx.cameras.push([...tokens].map((t) => ({ to: t, title, body, data: { kind: "camera", eventId, url: cameraEventLink(eventId) } })));
  return true;
}

const EventOut = z.object({
  id: z.string(),
  camera: z.string(),
  cameraName: z.string(),
  area: z.string().nullable(),
  kind: z.enum(CAMERA_KINDS),
  occurredAt: z.string(),
  summary: z.string(),
  personId: z.string().nullable(),
  personName: z.string().nullable(),
  visitorId: z.string().nullable(),
  visitorName: z.string().nullable(),
  visitorStatus: z.string().nullable(),
  who: z.enum(["household", "person", "visitor", "nobody"]),
  notified: z.boolean(),
  snapshotKey: z.string().nullable(),
  snapshotLink: z.string().nullable().describe("Signed link to the snapshot, valid 15 minutes; null where it can't be signed"),
  problem: z.string().nullable().describe("What went wrong getting the picture or the face (wrong camera name, storage…); null when nothing did"),
  confirmed: z.boolean().nullable().describe("Whether the picture shows what Unifi detected; false = nothing seen (a false detection or a late picture), null = not checked (rings, packages)"),
  labels: z.string().nullable().describe('What was in the picture, e.g. "Person 98%, Plant 91%"'),
  haAttributes: z.record(z.string(), z.unknown()).nullable().describe("Home Assistant's attributes of the trigger (Unifi's event_id…)"),
});

/** a.json() comes back as a JSON string (sometimes twice encoded) or an object. */
function parseJson(v: unknown): Record<string, unknown> | null {
  try {
    while (typeof v === "string") v = JSON.parse(v);
  } catch {
    return null;
  }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

async function eventView(ctx: OpContext, e: any, folks: Map<string, Person>, visitors: Map<string, any>): Promise<z.input<typeof EventOut>> {
  const who = whoFor(e, folks, visitors);
  const v = e.visitorId ? visitors.get(e.visitorId) : null;
  return {
    id: e.id,
    camera: e.camera,
    cameraName: e.cameraName ?? cameraLabel(e.camera),
    area: e.area ?? null,
    kind: (CAMERA_KINDS as readonly string[]).includes(e.kind) ? e.kind : "MOTION",
    occurredAt: e.occurredAt,
    // Recomputed so a visitor named later shows by name.
    summary: eventSummary((e.kind ?? "MOTION") as CameraKind, who, e.cameraName ?? cameraLabel(e.camera), e.confirmed ?? null),
    personId: e.personId ?? null,
    personName: who.type === "household" || who.type === "person" ? who.name : null,
    visitorId: v ? e.visitorId : null,
    visitorName: v?.name ?? null,
    visitorStatus: v?.status ?? null,
    who: who.type,
    notified: !!e.notified,
    snapshotKey: e.snapshotKey ?? null,
    snapshotLink: e.snapshotKey && ctx.fileLink ? await ctx.fileLink(e.snapshotKey).catch(() => null) : null,
    problem: e.problem ?? null,
    confirmed: e.confirmed ?? null,
    labels: e.labels ?? null,
    haAttributes: parseJson(e.haAttributes),
  };
}

export const recordCameraEvent = defineOp({
  name: "record_camera_event",
  domain: "cameras",
  access: "write",
  description:
    "Record a doorbell / camera event: Home Assistant calls this when Unifi Protect reports a ring, a person, a package or a vehicle (docs/cameras.md). Picks the best frame from the 5 seconds before to 5 after it in Unifi Protect's recording, recognizes the household's enrolled faces or a returning visitor, saves it with its snapshot, and pushes a notification for rings, packages and people who aren't from the household. Not for people to call by hand.",
  input: z.object({
    camera: z.string().regex(/^camera\.[a-z0-9_]+$/, "a Home Assistant camera entity, e.g. camera.front_door_high").describe("The camera to take the snapshot from"),
    kind: z.string().optional().describe('What happened, in Home Assistant\'s words: "ring", "person", "package", "vehicle", "animal", "motion". Default person.'),
    name: z.string().optional().describe("The camera's name, e.g. Front door (default: the synced device's name)"),
    occurredAt: z.string().optional().describe("ISO time it happened (default now)"),
    attributes: z.record(z.string(), z.unknown()).nullable().optional().describe("The trigger's Home Assistant attributes (Unifi's event_id, event_score…), kept on the event"),
  }),
  output: z.object({ event: EventOut, duplicate: z.boolean(), newFrequentVisitor: z.boolean() }),
  async run(ctx, input) {
    const cams = ctx.cameras;
    if (!cams?.snapshot) throw new OpError("Camera events can only be recorded through the Home Hub API (Home Assistant).");
    const kind = cameraKind(input.kind ?? "person");
    const parsed = input.occurredAt ? Date.parse(input.occurredAt) : NaN;
    const at = new Date(Number.isFinite(parsed) ? parsed : Date.now()).toISOString();
    const [folkList, tz, device] = await Promise.all([people(ctx), getHouseholdTimezone(ctx.client), cameraDevice(ctx, input.camera)]);
    const folks = new Map(folkList.map((p) => [p.id, p]));
    const cameraName = cameraLabel(input.camera, input.name ?? device?.friendlyName);

    const recent = (await loadCameraEvents(ctx, new Date(Date.parse(at) - 10 * 60_000).toISOString(), at)).filter((e) => e.camera === input.camera);
    // A detection the picture didn't back doesn't swallow the next one (that one may catch them).
    const dup = sameVisit({ kind, occurredAt: at }, recent.filter((e) => e.confirmed !== false));
    if (dup) {
      const visitors = new Map((await visitorsOf(ctx)).map((v) => [v.id, v]));
      return { event: await eventView(ctx, dup, folks, visitors), duplicate: true, newFrequentVisitor: false };
    }

    const attrs = cleanAttributes(input.attributes);
    // Saved first, so HA firing again for the same visit finds it while its frames are looked at.
    const { data: saved, errors } = await ctx.client.models.homeCameraEvent.create({
      camera: input.camera,
      cameraName,
      area: device?.area ?? null,
      kind,
      occurredAt: at,
      month: monthOf(at),
      snapshotKey: null,
      personId: null,
      visitorId: null,
      faceCount: 0,
      confirmed: null,
      haAttributes: attrs ? JSON.stringify(attrs) : null,
      summary: eventSummary(kind, { type: "nobody" }, cameraName, null),
      notified: false,
    });
    if (errors?.length || !saved) throw new Error(`homeCameraEvent: ${errors?.[0]?.message ?? "not saved"}`);
    if (ctx.startCameraAnalysis) {
      try {
        await ctx.startCameraAnalysis(saved.id);
        const visitors = new Map((await visitorsOf(ctx)).map((v) => [v.id, v]));
        return { event: await eventView(ctx, saved, folks, visitors), duplicate: false, newFrequentVisitor: false };
      } catch (err) {
        console.warn("[cameras] starting the analysis in the background:", err);
      }
    }
    const done = await analyzeCameraEvent(ctx, saved.id);
    return { event: done.event, duplicate: false, newFrequentVisitor: done.newFrequentVisitor };
  },
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `fn` over `items`, `limit` at a time, keeping their order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

type Frame = { data: Buffer; contentType: string };
/** A frame and what it showed. `offsetMs` is from the moment Unifi saw it (HA's report − EVENT_DELAY_MS). */
type Looked = ScoredFrame & { frame: Frame; labels: ImageLabel[] | null; search: FaceSearch | null };

const why = (err: unknown) => (err instanceof Error ? err.message : String(err));
const once = (problems: string[], prefix: string, err: unknown) => {
  if (!problems.some((p) => p.startsWith(prefix))) problems.push(`${prefix}: ${why(err)}`);
};

/** Rekognition labels (where the kind scores frames) and, with `face`, a face search on one frame. */
async function lookAt(ctx: OpContext, kind: CameraKind, frame: Frame, offsetMs: number, problems: string[], face: boolean): Promise<Looked> {
  const cams = ctx.cameras!;
  const out: Looked = { frame, offsetMs, score: 0, labels: null, search: null };
  if (findsPeople(kind) && cams.detectPeople) {
    try {
      out.labels = personLabels(await cams.detectPeople(frame.data));
      out.score = frameScore(kind, out.labels);
    } catch (err) {
      console.warn("[cameras] people:", err);
      once(problems, "Checking the picture", err);
    }
  } else if (cams.detectLabels && scoresFrames(kind)) {
    try {
      out.labels = await cams.detectLabels(frame.data);
      out.score = frameScore(kind, out.labels);
    } catch (err) {
      console.warn("[cameras] labels:", err);
      once(problems, "Checking the picture", err);
    }
  }
  if (face) await searchFace(ctx, out, problems);
  return out;
}

async function searchFace(ctx: OpContext, f: Looked, problems: string[]): Promise<void> {
  const cams = ctx.cameras!;
  if (f.search || !cams.searchEnrolled) return;
  try {
    f.search = await cams.searchEnrolled(f.frame.data);
    f.face = { faceFound: f.search.faceFound, enrolledSimilarity: f.search.matches[0]?.similarity ?? null, faceArea: f.search.faceArea ?? 0 };
  } catch (err) {
    console.warn("[cameras] face search:", err);
    once(problems, "Face search", err);
  }
}

/** Frames from the recording at these times (4 at a time), the ones that couldn't be read dropped; the first error. */
async function recordedFrames(ctx: OpContext, camera: string, times: string[]): Promise<{ frames: (Frame & { at: string })[]; error: unknown }> {
  let error: unknown = null;
  const got = await mapLimit(times, 4, async (t) => {
    try {
      const f = await ctx.cameras!.frameAt!(camera, t);
      return f.data.length ? { ...f, at: t } : null;
    } catch (err) {
      error ??= err;
      return null;
    }
  });
  return { frames: got.filter((f): f is Frame & { at: string } => !!f), error };
}

const frameKey = (f: Frame) => `${f.data.length}:${f.data.subarray(0, 64).toString("base64")}:${f.data.subarray(-64).toString("base64")}`;

/**
 * The small copy of a stored snapshot the lists show, beside it (`cameraThumbKey`).
 * Protect scales a recorded frame itself (`?width=`), so no image library here; a
 * live picture has no moment to ask for again, so it gets none (the lists fall
 * back to the full one), and neither does a frame Protect didn't scale.
 */
async function storeThumb(ctx: OpContext, camera: string, frame: Frame & { at?: string }, snapshotKey: string): Promise<void> {
  if (!frame.at || !ctx.cameras?.frameAt || !ctx.storage.putBytes) return;
  try {
    const small = await ctx.cameras.frameAt(camera, frame.at, { width: THUMB_WIDTH });
    if (!small.data.length || small.data.length >= frame.data.length * 0.6) return;
    await ctx.storage.putBytes(small, cameraThumbKey(snapshotKey));
  } catch (err) {
    console.warn("[cameras] thumbnail:", err);
  }
}

/**
 * The frames looked at for an event (lib/cameras.ts, "Picking the best
 * frame"): the one at the moment Unifi saw it, and when that doesn't show
 * enough, the recording around it; else the camera's live frame.
 */
async function lookAtEvent(ctx: OpContext, camera: string, kind: CameraKind, at: string, problems: string[], live = true): Promise<Looked[]> {
  const cams = ctx.cameras!;
  const faces = looksForFaces(kind);
  if (cams.frameAt) {
    const moment = new Date(Date.parse(at) - EVENT_DELAY_MS).toISOString();
    const looked: Looked[] = [];
    const seen = new Set<string>();
    let error: unknown = null;
    const wait1 = framesReadyIn(moment, Date.now(), 0);
    if (wait1 > 0) await sleep(wait1);
    const first = await recordedFrames(ctx, camera, [moment]);
    error = first.error;
    if (first.frames.length) {
      const f = await lookAt(ctx, kind, first.frames[0], 0, problems, faces);
      looked.push(f);
      seen.add(frameKey(f.frame));
      if (frameShowsEnough(kind, { score: f.score, faceFound: !!f.face?.faceFound })) return looked;
    }
    // Not enough on that one: the recording around it.
    const wait = framesReadyIn(moment);
    if (wait > 0) await sleep(wait);
    const times = frameTimes(moment, FRAME_COUNT).filter((t) => Math.abs(Date.parse(t) - Date.parse(moment)) > 300);
    const more = await recordedFrames(ctx, camera, times);
    error ??= more.error;
    const fresh = more.frames.filter((f) => {
      const k = frameKey(f);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const offset = (f: { at: string }) => Date.parse(f.at) - Date.parse(moment);
    if (scansAllFrames(kind)) {
      looked.push(...(await mapLimit(fresh, 4, (f) => lookAt(ctx, kind, f, offset(f), problems, false))));
      // Faces on the best few frames (the first one already has its search).
      await Promise.all(faceCandidates(looked).map((i) => (faces ? searchFace(ctx, looked[i], problems) : undefined)));
    } else {
      // Vehicles / animals: the first frame (closest to the moment) that shows one.
      const byCloseness = [...fresh].sort((x, y) => Math.abs(offset(x)) - Math.abs(offset(y)));
      for (const f of byCloseness) {
        const l = await lookAt(ctx, kind, f, offset(f), problems, false);
        looked.push(l);
        if (l.score > 0) break;
      }
    }
    if (looked.length) return looked;
    console.warn(`[cameras] Protect frames of ${camera}:`, error);
    problems.push(`Recording: ${why(error)} (used the live picture)`);
  }
  if (!cams.snapshot || !live) return [];
  try {
    const image = await cams.snapshot(camera);
    if (!image.data.length) throw new Error(`Home Assistant sent an empty picture for ${camera}`);
    return [await lookAt(ctx, kind, image, 0, problems, faces)];
  } catch (err) {
    console.warn(`[cameras] snapshot of ${camera}:`, err);
    problems.push(`Snapshot: ${why(err)}`);
    return [];
  }
}

/**
 * Looks at a recorded event (record_camera_event saved it): finds the frame
 * that shows best what Unifi saw (lookAtEvent, pickFrame), recognizes the
 * face on it, checks the detection, and pushes a notification when it's
 * worth one. The agent Lambda runs it in the background
 * (ctx.startCameraAnalysis); elsewhere record_camera_event does.
 */
export async function analyzeCameraEvent(
  ctx: OpContext,
  eventId: string,
  opts: { replay?: boolean } = {},
): Promise<{ event: z.infer<typeof EventOut>; newFrequentVisitor: boolean; replaced: boolean }> {
  const cams = ctx.cameras;
  if (!cams) throw new Error("No camera services here");
  const { data: event } = await ctx.client.models.homeCameraEvent.get({ id: eventId });
  if (!event) throw new Error(`Camera event ${eventId} not found`);
  const kind = event.kind as CameraKind;
  const at: string = event.occurredAt;
  const cameraName: string = event.cameraName;
  const [folkList, tz] = await Promise.all([people(ctx), getHouseholdTimezone(ctx.client)]);
  const folks = new Map(folkList.map((p) => [p.id, p]));

  // Why there's no picture, kept on the event so the page can say (a wrong camera name, storage refused it…).
  const problems: string[] = [];
  // A replay (reanalyze_camera_event) never takes today's live frame for an old event: no recording, no change.
  const looked = await lookAtEvent(ctx, event.camera, kind, at, problems, !opts.replay);
  if (opts.replay && !looked.length) {
    const visitors = new Map((await visitorsOf(ctx)).map((v) => [v.id, v]));
    return { event: await eventView(ctx, event, folks, visitors), newFrequentVisitor: false, replaced: false };
  }
  const pick = pickFrame(looked);
  const chosen = pick >= 0 ? looked[pick] : null;
  const image = chosen?.frame ?? null;

  let snapshotKey: string | null = null;
  if (image && ctx.storage.storeBytes) {
    try {
      snapshotKey = await ctx.storage.storeBytes({ data: image.data, contentType: image.contentType }, `${EVENTS_PREFIX}${localDay(at, tz)}/`);
    } catch (err) {
      console.warn("[cameras] saving the snapshot:", err);
      problems.push(`Saving the picture: ${why(err)}`);
    }
  }

  if (snapshotKey) await storeThumb(ctx, event.camera, chosen!.frame, snapshotKey);

  let found: Awaited<ReturnType<typeof identify>> = { personId: null, visitor: null, similarity: null, faceFound: false, newlyFrequent: false };
  if (image && looksForFaces(kind) && (chosen?.search || !problems.some((p) => p.startsWith("Face search")))) {
    try {
      found = await identify(ctx, image.data, localDay(at, tz), at, chosen?.search ?? undefined);
    } catch (err) {
      console.warn("[cameras] face search:", err);
      problems.push(`Face search: ${why(err)}`);
    }
  }
  // Does the picture show what Unifi saw? (Rings and packages aren't second-guessed.)
  let labels: ImageLabel[] | null = chosen?.labels ?? null;
  if (image && !labels && cams.detectLabels && confirmDetection(kind, [], false) !== null && !problems.some((p) => p.startsWith("Checking the picture"))) {
    try {
      labels = await cams.detectLabels(image.data);
    } catch (err) {
      console.warn("[cameras] labels:", err);
      problems.push(`Checking the picture: ${why(err)}`);
    }
  }
  const checked = confirmDetection(kind, [], false) !== null;
  const confirmed = checked ? confirmDetection(kind, labels, found.faceFound) : null;
  const visitors = new Map((await visitorsOf(ctx)).map((v) => [v.id, v]));
  if (found.visitor) visitors.set(found.visitor.id, found.visitor);
  const row = { personId: found.personId, visitorId: found.visitor?.id ?? null };
  const who = whoFor(row, folks, visitors);
  const summary = eventSummary(kind, who, cameraName, confirmed);
  const recent = (await loadCameraEvents(ctx, new Date(Date.parse(at) - 10 * 60_000).toISOString(), at)).filter((e) => e.camera === event.camera && e.id !== eventId);
  const notify = shouldNotify({ kind, occurredAt: at, ...row, confirmed }, who, recent);

  const patch = {
    id: eventId,
    snapshotKey,
    ...row,
    similarity: found.similarity,
    faceCount: found.faceFound ? 1 : 0,
    problem: problems.length ? problems.join(" · ").slice(0, 500) : null,
    confirmed,
    labels: checked && labels ? labelsText(labels) || "nothing recognizable" : null,
    summary,
  };
  const { data: updated, errors } = await ctx.client.models.homeCameraEvent.update(patch);
  if (errors?.length) throw new Error(`homeCameraEvent: ${errors[0].message}`);
  if (found.visitor) await ctx.client.models.homeCameraVisitor.update({ id: found.visitor.id, lastEventId: eventId });

  if (opts.replay && event.snapshotKey && snapshotKey && event.snapshotKey !== snapshotKey) {
    await ctx.storage.deleteObject?.(event.snapshotKey).catch((err: unknown) => console.warn("[cameras] old snapshot:", err));
    await ctx.storage.deleteObject?.(cameraThumbKey(event.snapshotKey)).catch(() => undefined);
  }
  let notified = opts.replay ? !!event.notified : false;
  if (notify && !opts.replay) {
    try {
      const body = found.newlyFrequent ? `${summary}\nThey've been here on ${FREQUENT_DAYS} different days. Name them on Cameras?` : summary;
      notified = await notifyHousehold(ctx, folkList, cameraName, body, eventId);
    } catch (err) {
      console.warn("[cameras] push:", err);
    }
    if (notified) await ctx.client.models.homeCameraEvent.update({ id: eventId, notified: true });
  }
  console.log(`[cameras] ${eventId} ${kind}: ${looked.length} frame(s), kept ${chosen ? `${chosen.offsetMs - EVENT_DELAY_MS}ms from HA's report` : "none"} — ${summary}`);
  if (!opts.replay) await purgeOldCameraData(ctx);
  return { event: await eventView(ctx, { ...event, ...(updated ?? patch), notified }, folks, visitors), newFrequentVisitor: found.newlyFrequent, replaced: true };
}

export const reanalyzeCameraEvent = defineOp({
  name: "reanalyze_camera_event",
  domain: "cameras",
  access: "write",
  description:
    "Looks at a recorded camera event again with the current rules (the best frame from Unifi Protect's recording, faces, whether it shows what Unifi saw) and replaces its snapshot, who and summary. Sends no notification; when the recording can't be read any more, the event is left as it is.",
  input: z.object({ eventId: z.string() }),
  output: z.object({ event: EventOut, replaced: z.boolean(), before: z.object({ confirmed: z.boolean().nullable(), summary: z.string().nullable(), snapshotKey: z.string().nullable() }) }),
  async run(ctx, input) {
    if (!ctx.cameras?.frameAt) throw new OpError("Camera events can only be looked at again through the Home Hub API (Home Assistant).");
    const { data: e } = await ctx.client.models.homeCameraEvent.get({ id: input.eventId });
    if (!e) throw new OpError(`No camera event ${input.eventId}`);
    const out = await analyzeCameraEvent(ctx, input.eventId, { replay: true });
    return { event: out.event, replaced: out.replaced, before: { confirmed: e.confirmed ?? null, summary: e.summary ?? null, snapshotKey: e.snapshotKey ?? null } };
  },
});

const SAMPLES_PREFIX = "home/cameras/samples/";

export const sampleCameraFrames = defineOp({
  name: "sample_camera_frames",
  domain: "cameras",
  access: "write",
  description:
    "Diagnostics for camera events: reads a camera's frames from Unifi Protect's recording around a moment (an event's, by default) and says what Rekognition sees on each (labels, a face, an enrolled match), to tune how long after the real moment Home Assistant's report comes. Changes no event; with keepFrames, saves the frames under home/cameras/samples/ with signed links.",
  input: z.object({
    eventId: z.string().optional().describe("A camera event: its camera and time"),
    camera: z.string().regex(/^camera\.[a-z0-9_]+$/).optional().describe("Else a camera entity…"),
    at: z.string().optional().describe("…and an ISO time"),
    fromSec: z.number().min(-30).max(0).default(-10).describe("First frame, seconds from the moment"),
    toSec: z.number().min(0).max(15).default(4).describe("Last frame, seconds from the moment"),
    stepSec: z.number().min(0.25).max(5).default(1),
    kind: z.string().optional().describe("What to score frames on (default the event's, else person)"),
    keepFrames: z.boolean().default(false),
  }),
  output: z.object({
    camera: z.string(),
    at: z.string(),
    kind: z.string(),
    frames: z.array(
      z.object({
        offsetSec: z.number(),
        at: z.string(),
        error: z.string().nullable(),
        labels: z.string().nullable(),
        score: z.number(),
        faceFound: z.boolean(),
        faceArea: z.number(),
        enrolledSimilarity: z.number().nullable(),
        link: z.string().nullable(),
      }),
    ),
    best: z.object({ offsetSec: z.number(), firstFaceSec: z.number().nullable(), firstSeenSec: z.number().nullable() }).nullable(),
  }),
  async run(ctx, input) {
    const cams = ctx.cameras;
    if (!cams?.frameAt) throw new OpError("Frames from the recording can only be read through the Home Hub API (Home Assistant).");
    let camera = input.camera;
    let at = input.at;
    let kindRaw = input.kind;
    if (input.eventId) {
      const { data: e } = await ctx.client.models.homeCameraEvent.get({ id: input.eventId });
      if (!e) throw new OpError(`No camera event ${input.eventId}`);
      camera ??= e.camera;
      at ??= e.occurredAt;
      kindRaw ??= e.kind;
    }
    if (!camera || !at || !Number.isFinite(Date.parse(at))) throw new OpError("Give an eventId, or a camera and an ISO time");
    const kind = cameraKind(kindRaw ?? "person");
    const base = Date.parse(at);
    const times: string[] = [];
    for (let s = input.fromSec; s <= input.toSec + 1e-9; s += input.stepSec) times.push(new Date(Math.round(base + s * 1000)).toISOString());
    const problems: string[] = [];
    const tz = await getHouseholdTimezone(ctx.client);
    const frames = await mapLimit(times, 4, async (t) => {
      const offsetSec = Math.round((Date.parse(t) - base) / 10) / 100;
      const row = { offsetSec, at: t, error: null as string | null, labels: null as string | null, score: 0, faceFound: false, faceArea: 0, enrolledSimilarity: null as number | null, link: null as string | null };
      try {
        const f = await cams.frameAt!(camera!, t);
        const l = await lookAt(ctx, kind, f, 0, problems, looksForFaces(kind));
        row.labels = l.labels ? labelsText(l.labels) : null;
        row.score = Math.round(l.score * 1000) / 1000;
        row.faceFound = !!l.face?.faceFound;
        row.faceArea = Math.round((l.face?.faceArea ?? 0) * 10000) / 10000;
        row.enrolledSimilarity = l.face?.enrolledSimilarity ?? null;
        if (input.keepFrames && ctx.storage.storeBytes) {
          const key = await ctx.storage.storeBytes(f, `${SAMPLES_PREFIX}${localDay(at!, tz)}/`);
          row.link = ctx.fileLink ? await ctx.fileLink(key).catch(() => null) : null;
        }
      } catch (err) {
        row.error = why(err);
      }
      return row;
    });
    if (problems.length) console.warn("[cameras] sample:", problems.join(" · "));
    const ok = frames.filter((f) => !f.error);
    const i = pickFrame(ok.map((f) => ({ offsetMs: f.offsetSec * 1000, score: f.score, face: { faceFound: f.faceFound, enrolledSimilarity: f.enrolledSimilarity, faceArea: f.faceArea } })));
    return {
      camera,
      at: new Date(base).toISOString(),
      kind,
      frames,
      best:
        i >= 0
          ? { offsetSec: ok[i].offsetSec, firstFaceSec: ok.find((f) => f.faceFound)?.offsetSec ?? null, firstSeenSec: ok.find((f) => f.score > 0)?.offsetSec ?? null }
          : null,
    };
  },
});

export const deleteCameraSamples = defineOp({
  name: "delete_camera_samples",
  domain: "cameras",
  access: "write",
  description: "Deletes frames sample_camera_frames saved (keepFrames), by their keys under home/cameras/samples/. Nothing else can be deleted with it.",
  input: z.object({ keys: z.array(z.string()).min(1).max(1000) }),
  output: z.object({ deleted: z.number(), refused: z.array(z.string()) }),
  async run(ctx, input) {
    if (!ctx.storage.deleteObject) throw new OpError("Files can't be deleted here.");
    const ok = (k: string) => k.startsWith(SAMPLES_PREFIX) && !k.includes("..");
    const keys = [...new Set(input.keys)];
    const refused = keys.filter((k) => !ok(k));
    await mapLimit(keys.filter(ok), 8, (k) => ctx.storage.deleteObject!(k));
    return { deleted: keys.length - refused.length, refused };
  },
});

export const listCameraEvents = defineOp({
  name: "list_camera_events",
  domain: "cameras",
  access: "read",
  description:
    "Doorbell / camera events (Unifi Protect through Home Assistant), newest first: rings, people, packages, vehicles, with who it was (someone from the household, a named visitor like the UPS driver, or someone unknown) and a snapshot link. Answers 'who came by today?', 'did the package arrive?', 'when did the UPS guy come?'. Kept 90 days.",
  input: z.object({
    days: z.number().int().min(1).max(90).optional().describe("The last N days (default 7). Ignored when from is given."),
    from: z.string().optional().describe("From this ISO date / time"),
    to: z.string().optional().describe("Up to this ISO date / time (default now)"),
    camera: z.string().optional().describe("Only this camera entity"),
    kinds: z.array(z.enum(CAMERA_KINDS)).optional().describe("Only these kinds"),
    visitorId: z.string().optional().describe("Only this visitor"),
    personId: z.string().optional().describe("Only this person"),
    limit: z.number().int().min(1).max(500).optional().describe("At most this many (default 200)"),
    unconfirmed: z
      .enum(["hide", "show", "only"])
      .optional()
      .describe("Detections the picture didn't back (nothing seen: a false detection or a late picture). Default hide."),
  }),
  output: z.object({
    events: z.array(EventOut),
    cameras: z.array(z.object({ camera: z.string(), name: z.string() })),
    total: z.number(),
    unconfirmedCount: z.number().describe("Detections in the period the picture didn't back"),
  }),
  async run(ctx, input) {
    const toIso = input.to ? new Date(Date.parse(input.to.length === 10 ? `${input.to}T23:59:59` : input.to)).toISOString() : new Date().toISOString();
    const fromIso = input.from
      ? new Date(Date.parse(input.from.length === 10 ? `${input.from}T00:00:00` : input.from)).toISOString()
      : new Date(Date.parse(toIso) - (input.days ?? 7) * DAY_MS).toISOString();
    if (!Number.isFinite(Date.parse(fromIso)) || !Number.isFinite(Date.parse(toIso))) throw new OpError("from / to must be ISO dates");
    const [rows, folkList, visitorList] = await Promise.all([loadCameraEvents(ctx, fromIso, toIso), people(ctx), visitorsOf(ctx)]);
    const folks = new Map(folkList.map((p) => [p.id, p]));
    const visitors = new Map(visitorList.map((v) => [v.id, v]));
    const cameras = new Map<string, string>();
    for (const e of rows) if (!cameras.has(e.camera)) cameras.set(e.camera, e.cameraName ?? cameraLabel(e.camera));
    const match = rows.filter(
      (e) =>
        (!input.camera || e.camera === input.camera) &&
        (!input.kinds?.length || input.kinds.includes(e.kind)) &&
        (!input.visitorId || e.visitorId === input.visitorId) &&
        (!input.personId || e.personId === input.personId),
    );
    const unconfirmedCount = match.filter((e) => e.confirmed === false).length;
    const mode = input.unconfirmed ?? "hide";
    const kept = match.filter((e) => (mode === "show" ? true : mode === "only" ? e.confirmed === false : e.confirmed !== false));
    const page = kept.slice(0, input.limit ?? 200);
    return {
      events: await Promise.all(page.map((e) => eventView(ctx, e, folks, visitors))),
      cameras: [...cameras].map(([camera, name]) => ({ camera, name })),
      total: kept.length,
      unconfirmedCount,
    };
  },
});

const VisitorOut = z.object({
  id: z.string(),
  status: z.enum(["UNKNOWN", "FREQUENT", "NAMED"]),
  name: z.string().nullable(),
  contactId: z.string().nullable(),
  businessId: z.string().nullable(),
  linkedName: z.string().nullable().describe("The contact's or business's name"),
  daysSeen: z.number(),
  sightingDays: z.array(z.string()),
  firstSeenAt: z.string().nullable(),
  lastSeenAt: z.string().nullable(),
  lastEventId: z.string().nullable(),
  notifyOnArrival: z.boolean(),
  forgetOn: z.string().nullable().describe("An unknown visitor's face is deleted on this day unless they come back"),
  photoKey: z.string().nullable().describe("Their kept photo, else the latest event's snapshot"),
  photoLink: z.string().nullable(),
});

export const listCameraVisitors = defineOp({
  name: "list_camera_visitors",
  domain: "cameras",
  access: "read",
  description:
    "People the doorbell cameras see who aren't from the household: FREQUENT ones (seen on 3+ different days within 30 days, waiting to be named, e.g. the UPS driver), NAMED ones, and UNKNOWN ones (forgotten after 30 days unless they come back). Name one with update_camera_visitor; forget one with delete_camera_visitor.",
  input: z.object({ status: z.enum(["UNKNOWN", "FREQUENT", "NAMED"]).optional().describe("Only these (default: all)") }),
  output: z.object({ visitors: z.array(VisitorOut), counts: z.object({ unknown: z.number(), frequent: z.number(), named: z.number() }) }),
  async run(ctx, input) {
    const [all, folkList, businesses] = await Promise.all([visitorsOf(ctx), people(ctx), listAllPages<any>(ctx.client.models.homeBusiness)]);
    const names = new Map<string, string>([...folkList.map((p) => [p.id, p.name] as const), ...businesses.map((b) => [b.id, b.name] as const)]);
    const lastSnap = new Map<string, string>();
    const needSnap = all.filter((v) => !v.photoKey && v.lastEventId);
    await Promise.all(
      needSnap.map(async (v) => {
        const { data } = await ctx.client.models.homeCameraEvent.get({ id: v.lastEventId });
        if (data?.snapshotKey) lastSnap.set(v.id, data.snapshotKey);
      }),
    );
    const rank = { FREQUENT: 0, NAMED: 1, UNKNOWN: 2 } as const;
    const list = all
      .filter((v) => !input.status || (v.status ?? "UNKNOWN") === input.status)
      .sort((a, b) => rank[(a.status ?? "UNKNOWN") as VisitorStatus] - rank[(b.status ?? "UNKNOWN") as VisitorStatus] || String(b.lastSeenAt ?? "").localeCompare(String(a.lastSeenAt ?? "")));
    const visitors = await Promise.all(
      list.map(async (v) => {
        const status = (v.status ?? "UNKNOWN") as VisitorStatus;
        const photoKey = v.photoKey ?? lastSnap.get(v.id) ?? null;
        const days = (v.sightingDays ?? []).filter(Boolean) as string[];
        return {
          id: v.id,
          status,
          name: v.name ?? null,
          contactId: v.contactId ?? null,
          businessId: v.businessId ?? null,
          linkedName: names.get(v.contactId ?? v.businessId ?? "") ?? null,
          daysSeen: days.length,
          sightingDays: days,
          firstSeenAt: v.firstSeenAt ?? null,
          lastSeenAt: v.lastSeenAt ?? null,
          lastEventId: v.lastEventId ?? null,
          notifyOnArrival: !!v.notifyOnArrival,
          forgetOn: status === "UNKNOWN" && v.lastSeenAt ? new Date(Date.parse(v.lastSeenAt) + VISITOR_KEEP_DAYS * DAY_MS).toISOString().slice(0, 10) : null,
          photoKey,
          photoLink: photoKey && ctx.fileLink ? await ctx.fileLink(photoKey).catch(() => null) : null,
        };
      }),
    );
    const count = (s: VisitorStatus) => all.filter((v) => (v.status ?? "UNKNOWN") === s).length;
    return { visitors, counts: { unknown: count("UNKNOWN"), frequent: count("FREQUENT"), named: count("NAMED") } };
  },
});

export const updateCameraVisitor = defineOp({
  name: "update_camera_visitor",
  domain: "cameras",
  access: "write",
  description:
    "Name a camera visitor (\"UPS driver\"), optionally linking them to a contact or business, so the doorbell says who it is and keeps their face. notifyOnArrival: still send a notification when they show up (packages and rings always notify). Naming an unknown visitor keeps them too.",
  input: z.object({
    visitorId: z.string(),
    name: z.string().nullable().optional().describe("What to call them; default the contact's / business's name"),
    contactId: z.string().nullable().optional().describe("A contact (homePerson) they are"),
    businessId: z.string().nullable().optional().describe("A business they come for (homeBusiness), e.g. UPS"),
    notifyOnArrival: z.boolean().optional(),
  }),
  output: z.object({ visitor: z.object({ id: z.string(), status: z.string(), name: z.string().nullable() }) }),
  async run(ctx, input) {
    const { data: v } = await ctx.client.models.homeCameraVisitor.get({ id: input.visitorId });
    if (!v) throw new OpError(`No camera visitor with id ${input.visitorId}`);
    const patch: Record<string, unknown> = { id: v.id };
    if (input.contactId !== undefined) patch.contactId = input.contactId;
    if (input.businessId !== undefined) patch.businessId = input.businessId;
    if (input.notifyOnArrival !== undefined) patch.notifyOnArrival = input.notifyOnArrival;
    let name = input.name === undefined ? v.name : input.name?.trim() || null;
    if (!name && (input.contactId || input.businessId)) {
      const linked = input.contactId
        ? (await ctx.client.models.homePerson.get({ id: input.contactId })).data
        : (await ctx.client.models.homeBusiness.get({ id: input.businessId })).data;
      if (!linked) throw new OpError(`No ${input.contactId ? "contact" : "business"} with that id`);
      name = linked.name;
    }
    patch.name = name;
    patch.status = name ? "NAMED" : v.status === "NAMED" ? "FREQUENT" : (v.status ?? "UNKNOWN");
    // Kept from now on: give them a photo of their own (event snapshots go after 90 days).
    if (name && !v.photoKey && v.lastEventId && ctx.storage.copyStored) {
      const { data: last } = await ctx.client.models.homeCameraEvent.get({ id: v.lastEventId });
      if (last?.snapshotKey) patch.photoKey = await ctx.storage.copyStored(last.snapshotKey, VISITORS_PREFIX).catch(() => null);
    }
    const { data, errors } = await ctx.client.models.homeCameraVisitor.update(patch);
    if (errors?.length) throw new Error(errors[0].message);
    return { visitor: { id: v.id, status: String(data?.status ?? patch.status), name: (data?.name ?? name) || null } };
  },
});

/** Points a visitor's events at someone else (another visitor, or a person), with their summary. */
async function repointVisitorEvents(ctx: OpContext, visitorId: string, to: { visitorId: string | null; personId: string | null }): Promise<number> {
  const events = await listAllPages<any>(ctx.client.models.homeCameraEvent, { filter: { visitorId: { eq: visitorId } } });
  if (!events.length) return 0;
  const [folkList, visitorList] = await Promise.all([people(ctx), visitorsOf(ctx)]);
  const folks = new Map(folkList.map((p) => [p.id, p]));
  const visitors = new Map(visitorList.map((v) => [v.id, v]));
  for (const e of events) {
    const who = whoFor(to, folks, visitors);
    const summary = eventSummary((e.kind ?? "MOTION") as CameraKind, who, e.cameraName ?? cameraLabel(e.camera), e.confirmed ?? null);
    const { errors } = await ctx.client.models.homeCameraEvent.update({ id: e.id, visitorId: to.visitorId, personId: to.personId, summary });
    if (errors?.length) throw new Error(`homeCameraEvent ${e.id}: ${errors[0].message}`);
  }
  return events.length;
}

export const mergeCameraVisitors = defineOp({
  name: "merge_camera_visitors",
  domain: "cameras",
  access: "write",
  description:
    "Two camera visitors who are the same person: `visitorId` is merged into `intoVisitorId` (its faces, the days they were seen and its events move over; a name the kept one has wins) and goes away. For someone from the household or a contact, use camera_visitor_is_person instead.",
  input: z.object({
    visitorId: z.string().describe("The visitor that goes away"),
    intoVisitorId: z.string().describe("The visitor that stays"),
  }),
  output: z.object({ visitor: z.object({ id: z.string(), status: z.string(), name: z.string().nullable() }), events: z.number() }),
  async run(ctx, input) {
    if (input.visitorId === input.intoVisitorId) throw new OpError("That's the same visitor");
    const [{ data: from }, { data: into }] = await Promise.all([
      ctx.client.models.homeCameraVisitor.get({ id: input.visitorId }),
      ctx.client.models.homeCameraVisitor.get({ id: input.intoVisitorId }),
    ]);
    if (!from) throw new OpError(`No camera visitor with id ${input.visitorId}`);
    if (!into) throw new OpError(`No camera visitor with id ${input.intoVisitorId}`);
    const { patch, drop, dropPhotoKey } = mergeVisitors(into, from);
    const { data, errors } = await ctx.client.models.homeCameraVisitor.update(patch);
    if (errors?.length) throw new Error(errors[0].message);
    const events = await repointVisitorEvents(ctx, from.id, { visitorId: into.id, personId: null });
    if (drop.length && ctx.cameras) await ctx.cameras.deleteVisitorFaces(drop).catch(() => undefined);
    if (dropPhotoKey && ctx.storage.deleteObject) await ctx.storage.deleteObject(dropPhotoKey).catch(() => undefined);
    await ctx.client.models.homeCameraVisitor.delete({ id: from.id });
    return { visitor: { id: into.id, status: String(data?.status ?? patch.status), name: (data?.name ?? patch.name ?? null) as string | null }, events };
  },
});

/** How many of a visitor's pictures are enrolled as the person's face. */
const ENROLL_PICTURES = 3;

export const cameraVisitorIsPerson = defineOp({
  name: "camera_visitor_is_person",
  domain: "cameras",
  access: "write",
  description:
    "A camera visitor is really someone we know (someone from the household, or a contact like grandma): their face from the visitor's pictures is enrolled as that person's (so the cameras and photos recognize them from now on), the visitor's events become that person's, and the visitor goes away.",
  input: z.object({ visitorId: z.string(), personId: z.string().describe("The homePerson they are") }),
  output: z.object({ person: z.object({ id: z.string(), name: z.string() }), facesEnrolled: z.number(), events: z.number() }),
  async run(ctx, input) {
    const { data: v } = await ctx.client.models.homeCameraVisitor.get({ id: input.visitorId });
    if (!v) throw new OpError(`No camera visitor with id ${input.visitorId}`);
    const { data: person } = await ctx.client.models.homePerson.get({ id: input.personId });
    if (!person) throw new OpError(`No person with id ${input.personId}`);
    if (!ctx.cameras?.indexEnrolled) throw new OpError("Enrolling a face isn't available here");
    // Their pictures, best first: a snapshot with only their face, newest first; their kept photo last.
    const events = await listAllPages<any>(ctx.client.models.homeCameraEvent, { filter: { visitorId: { eq: v.id } } });
    const keys = [
      ...events
        .filter((e) => e.snapshotKey)
        .sort((a, b) => Number((a.faceCount ?? 1) !== 1) - Number((b.faceCount ?? 1) !== 1) || String(b.occurredAt).localeCompare(String(a.occurredAt)))
        .map((e) => e.snapshotKey as string),
      ...(v.photoKey ? [v.photoKey as string] : []),
    ];
    let enrolled = 0;
    for (const key of [...new Set(keys)]) {
      if (enrolled >= ENROLL_PICTURES) break;
      const [face] = await ctx.cameras.indexEnrolled(key, 1).catch(() => []);
      if (!face) continue;
      const { errors } = await ctx.client.models.homePersonFace.create({ personId: person.id, rekognitionFaceId: face.faceId, confidence: face.confidence });
      if (errors?.length) {
        await ctx.cameras.deleteEnrolledFaces?.([face.faceId]).catch(() => undefined);
        throw new Error(`homePersonFace: ${errors[0].message}`);
      }
      enrolled++;
    }
    const moved = await repointVisitorEvents(ctx, v.id, { visitorId: null, personId: person.id });
    await removeCameraVisitor(ctx, v);
    return { person: { id: person.id, name: person.name }, facesEnrolled: enrolled, events: moved };
  },
});

export const cameraOps = [recordCameraEvent, reanalyzeCameraEvent, sampleCameraFrames, deleteCameraSamples, listCameraEvents, listCameraVisitors, updateCameraVisitor, mergeCameraVisitors, cameraVisitorIsPerson] as const;
