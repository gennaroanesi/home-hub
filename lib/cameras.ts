// Doorbell / camera events (Unifi Protect through Home Assistant): what kind
// of event HA reported, who it was, whether to tell anyone, and how long
// things are kept. Pure; the op is lib/ops/cameras.ts.
//
// Who: a face is first looked for among the household's enrolled faces
// (the photos collection, /admin/faces). Anyone else becomes a visitor in a
// separate collection that never mixes with photos. A visitor is kept 30
// days, unless they come back on 3 different days within 30 days: then
// they're FREQUENT (the UPS driver) and kept until someone names or
// forgets them. Events and their snapshots are kept 90 days.

export const CAMERA_KINDS = ["RING", "PERSON", "PACKAGE", "VEHICLE", "ANIMAL", "MOTION"] as const;
export type CameraKind = (typeof CAMERA_KINDS)[number];

export const EVENT_KEEP_DAYS = 90;
export const VISITOR_KEEP_DAYS = 30;
/** Distinct days within VISITOR_KEEP_DAYS that make a visitor FREQUENT. */
export const FREQUENT_DAYS = 3;
/** Rekognition similarity (0-100) that counts as the same face. */
export const FACE_MATCH = 90;
/**
 * A visitor's face matches one of theirs from this similarity: lower than
 * the household's (the same person at another angle or light at the door
 * scores 85-90), and a wrong visitor match costs less than a wrong household one.
 */
export const VISITOR_MATCH = 85;
/** A second event of the same kind on the same camera within this is the same visit. */
export const SAME_VISIT_MS = 45_000;
/** No second notification for the same camera and person within this. */
export const NOTIFY_QUIET_MS = 3 * 60_000;
/** Faces kept per visitor (more angles match better). */
export const MAX_VISITOR_FACES = 8;

const DAY_MS = 86_400_000;

/** HA's words ("ring", "doorbell", "person_detected", "package") → a kind. */
export function cameraKind(raw: string | null | undefined): CameraKind {
  const s = (raw ?? "").toLowerCase();
  if (/ring|doorbell|press/.test(s)) return "RING";
  if (/package|parcel/.test(s)) return "PACKAGE";
  if (/vehicle|car\b/.test(s)) return "VEHICLE";
  if (/animal|pet|dog|cat/.test(s)) return "ANIMAL";
  if (/person|people|face|human/.test(s)) return "PERSON";
  return "MOTION";
}

// ── Checking Unifi's detection against the picture ──────────────────────────
// Rekognition's object labels on the snapshot (DetectLabels). Unifi's
// "person" / "vehicle" / "animal" with none of these in the picture (a
// false detection at night, or the picture came a moment late) is
// unconfirmed: saved, but no notification and hidden from lists by default.
// Rings are never second-guessed (someone pressed the button), and neither
// are packages (a box under a bush is easy to miss; a missed delivery
// notification is worse than an extra one).

/** A DetectLabels label; `area` is the share of the picture (0-1) its biggest instance takes, where it has instances. */
export type ImageLabel = { name: string; confidence: number; area?: number };

/** Confidence (0-100) a label needs to count. */
export const LABEL_CONFIDENCE = 60;

const CONFIRMING: Partial<Record<CameraKind, string[]>> = {
  PERSON: ["Person", "Human", "Man", "Woman", "Boy", "Girl", "Child", "Adult", "Face"],
  VEHICLE: ["Car", "Vehicle", "Truck", "Automobile", "Van", "Pickup Truck", "Transportation", "Motorcycle", "Bus", "Suv"],
  ANIMAL: ["Animal", "Dog", "Cat", "Pet", "Mammal", "Bird", "Wildlife", "Canine", "Deer"],
};

/**
 * Whether the picture backs the kind: true / false, or null when it isn't
 * checked (rings, packages, motion, no picture). A face found counts as a person.
 */
export function confirmDetection(kind: CameraKind, labels: ImageLabel[] | null, faceFound = false): boolean | null {
  const want = CONFIRMING[kind];
  if (!want || !labels) return null;
  if (kind === "PERSON" && faceFound) return true;
  const names = new Set(want.map((n) => n.toLowerCase()));
  return labels.some((l) => l.confidence >= LABEL_CONFIDENCE && names.has(l.name.toLowerCase()));
}

// People: general labels miss them on the doorbell's wide lens (a delivery
// driver walking up with a box came back as "Walking, Package", never
// "Person"), so people come from Rekognition's PPE detection, which finds
// bodies with their boxes. Someone taking under PERSON_MIN_AREA of the
// picture is a passer-by on the far sidewalk ("Person far away"): it
// doesn't confirm a detection.

export type SeenPerson = { confidence: number; area: number; face: boolean };
/** Share of the picture (0-1) a person must take to count as at the house. */
export const PERSON_MIN_AREA = 0.005;

/** People found on a frame as labels: "Person" close by, "Person far away" otherwise. */
export function personLabels(people: SeenPerson[]): ImageLabel[] {
  return people.map((p) => ({ name: p.area >= PERSON_MIN_AREA || p.face ? "Person" : "Person far away", confidence: p.confidence, area: p.area }));
}

/** Whether people are found with PPE detection rather than labels. */
export const findsPeople = (k: CameraKind) => k === "PERSON" || k === "RING";

/** "Person 98%, Plant 91%": what the picture had, for the event window. */
export function labelsText(labels: ImageLabel[], max = 8): string {
  return labels
    .filter((l) => l.confidence >= LABEL_CONFIDENCE)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, max)
    .map((l) => `${l.name} ${Math.round(l.confidence)}%`)
    .join(", ");
}

/**
 * Home Assistant's attributes for the trigger, kept on the event (Unifi's
 * event_id, event_score…). Anything that looks like a secret or a picture URL
 * is dropped, and the whole thing is capped.
 */
export function cleanAttributes(attrs: unknown, maxChars = 4000): Record<string, unknown> | null {
  if (!attrs || typeof attrs !== "object" || Array.isArray(attrs)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs as Record<string, unknown>)) {
    if (/token|secret|password|access|picture|url|key/i.test(k)) continue;
    if (typeof v === "string" && /token=|access_token|https?:\/\//i.test(v)) continue;
    out[k] = v;
  }
  if (!Object.keys(out).length) return null;
  return JSON.stringify(out).length > maxChars ? null : out;
}

/** Kinds worth looking for a face on. */
export const looksForFaces = (k: CameraKind) => k === "RING" || k === "PERSON" || k === "PACKAGE";

/** "camera.front_door_high_resolution_channel" → "Front door" when HA gives no name. */
export function cameraLabel(entityId: string, friendlyName?: string | null): string {
  const name = friendlyName?.trim();
  if (name) return name.replace(/\s+(high|medium|low)(\s+resolution)?(\s+channel)?$/i, "").trim() || name;
  const base = entityId.replace(/^camera\./, "").replace(/_(high|medium|low)(_resolution)?(_channel)?$/, "");
  const words = base.replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : entityId;
}

/** "2026-12" (UTC): the event index partition. */
export const monthOf = (iso: string) => iso.slice(0, 7);

/** Every "YYYY-MM" from one instant's month to the other's, inclusive. */
export function monthsFromTo(fromIso: string, toIso: string): string[] {
  const out: string[] = [];
  let [y, m] = monthOf(fromIso).split("-").map(Number);
  const [ty, tm] = monthOf(toIso).split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) (m = 1), y++;
  }
  return out;
}

/** The local day (YYYY-MM-DD) of an instant in a timezone. */
export function localDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

export type VisitorStatus = "UNKNOWN" | "FREQUENT" | "NAMED";

export type VisitorLike = {
  id: string;
  status?: VisitorStatus | null;
  name?: string | null;
  faceIds?: (string | null)[] | null;
  sightingDays?: (string | null)[] | null;
  firstSeenAt?: string | null;
  lastSeenAt?: string | null;
  notifyOnArrival?: boolean | null;
};

/**
 * A visitor seen again on `day`: the days they've been seen (only the last
 * VISITOR_KEEP_DAYS count for becoming frequent; a known one keeps them
 * all, capped) and their status after it.
 */
export function recordSighting(v: VisitorLike, day: string): { sightingDays: string[]; status: VisitorStatus; becameFrequent: boolean } {
  const days = [...new Set([...(v.sightingDays ?? []).filter((d): d is string => !!d), day])].sort();
  const status = (v.status ?? "UNKNOWN") as VisitorStatus;
  if (status !== "UNKNOWN") return { sightingDays: days.slice(-60), status, becameFrequent: false };
  const since = new Date(Date.parse(`${day}T00:00:00Z`) - (VISITOR_KEEP_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  const recent = days.filter((d) => d >= since);
  const frequent = recent.length >= FREQUENT_DAYS;
  return { sightingDays: recent, status: frequent ? "FREQUENT" : "UNKNOWN", becameFrequent: frequent };
}

export type MergeableVisitor = VisitorLike & {
  contactId?: string | null;
  businessId?: string | null;
  photoKey?: string | null;
  lastEventId?: string | null;
};

/**
 * Two visitors who are the same person (merge_camera_visitors): `into`
 * stays and takes `from`'s faces (`into`'s first, up to MAX_VISITOR_FACES;
 * `drop` are the faces to delete), days and links. A name, contact or
 * photo `into` has wins; the status is the more known of the two, or
 * FREQUENT when their days together make it.
 */
export function mergeVisitors(
  into: MergeableVisitor,
  from: MergeableVisitor,
): { patch: Record<string, unknown>; drop: string[]; dropPhotoKey: string | null } {
  const faces = (v: VisitorLike) => (v.faceIds ?? []).filter((f): f is string => !!f);
  const all = [...new Set([...faces(into), ...faces(from)])];
  const keep = all.slice(0, MAX_VISITOR_FACES);
  const days = [...new Set([...(into.sightingDays ?? []), ...(from.sightingDays ?? [])].filter((d): d is string => !!d))].sort();
  const name = into.name || from.name || null;
  const rank = { UNKNOWN: 0, FREQUENT: 1, NAMED: 2 } as const;
  const known = [into, from].map((v) => (v.status ?? "UNKNOWN") as VisitorStatus).sort((a, b) => rank[b] - rank[a])[0];
  let status: VisitorStatus = name ? "NAMED" : known;
  let sightingDays = days.slice(-60);
  if (status === "UNKNOWN" && days.length) {
    const seen = recordSighting({ id: into.id, status: "UNKNOWN", sightingDays: days }, days[days.length - 1]);
    status = seen.status;
    sightingDays = seen.sightingDays;
  }
  const first = [into.firstSeenAt, from.firstSeenAt].filter((x): x is string => !!x).sort()[0] ?? null;
  const later = (from.lastSeenAt ?? "") > (into.lastSeenAt ?? "") ? from : into;
  const photoKey = into.photoKey || from.photoKey || null;
  return {
    patch: {
      id: into.id,
      name,
      status,
      faceIds: keep,
      sightingDays,
      firstSeenAt: first,
      lastSeenAt: later.lastSeenAt ?? null,
      lastEventId: later.lastEventId ?? into.lastEventId ?? from.lastEventId ?? null,
      contactId: into.contactId ?? from.contactId ?? null,
      businessId: into.businessId ?? from.businessId ?? null,
      notifyOnArrival: !!(into.notifyOnArrival || from.notifyOnArrival),
      photoKey,
    },
    drop: all.slice(keep.length),
    dropPhotoKey: from.photoKey && from.photoKey !== photoKey ? from.photoKey : null,
  };
}

/** An unknown visitor not seen for VISITOR_KEEP_DAYS: their faces and row go. */
export function visitorExpired(v: VisitorLike, now: Date): boolean {
  if ((v.status ?? "UNKNOWN") !== "UNKNOWN") return false;
  const last = Date.parse(v.lastSeenAt ?? v.firstSeenAt ?? "");
  return !Number.isFinite(last) || now.getTime() - last > VISITOR_KEEP_DAYS * DAY_MS;
}

/** Events older than this instant are deleted with their snapshot. */
export const eventCutoff = (now: Date) => new Date(now.getTime() - EVENT_KEEP_DAYS * DAY_MS).toISOString();

export type Who =
  | { type: "household"; name: string }
  | { type: "person"; name: string } // enrolled, not in the household (grandma)
  | { type: "visitor"; name: string | null; status: VisitorStatus; notifyOnArrival: boolean }
  | { type: "nobody" }; // no face seen

const KIND_ICON: Record<CameraKind, string> = { RING: "🔔", PERSON: "🚶", PACKAGE: "📦", VEHICLE: "🚗", ANIMAL: "🐾", MOTION: "👀" };

function whoName(who: Who): string | null {
  if (who.type === "household" || who.type === "person") return who.name;
  if (who.type === "visitor") return who.name ?? (who.status === "FREQUENT" ? "A frequent visitor" : "Someone new");
  return null;
}

/** One line for lists and notifications: "📦 Package at Front door · UPS driver". */
export function eventSummary(kind: CameraKind, who: Who, camera: string, confirmed: boolean | null = null): string {
  const name = whoName(who);
  if (confirmed === false) return `${KIND_ICON.MOTION} Nothing seen at ${camera} (Unifi: ${kind.toLowerCase()})`;
  switch (kind) {
    case "RING":
      return `${KIND_ICON.RING} ${name ?? "Someone"} rang at ${camera}`;
    case "PACKAGE":
      return `${KIND_ICON.PACKAGE} Package at ${camera}${name ? ` · ${name}` : ""}`;
    case "PERSON":
      return `${KIND_ICON.PERSON} ${name ?? "Someone"} at ${camera}`;
    case "VEHICLE":
      return `${KIND_ICON.VEHICLE} Vehicle at ${camera}`;
    case "ANIMAL":
      return `${KIND_ICON.ANIMAL} Animal at ${camera}`;
    default:
      return `${KIND_ICON.MOTION} Motion at ${camera}`;
  }
}

export type RecentEvent = { kind?: string | null; occurredAt: string; notified?: boolean | null; personId?: string | null; visitorId?: string | null };

/**
 * Whether to push this one (never one the picture didn't confirm,
 * confirmDetection): a ring or a package always (unless one just
 * went out for the same), a person unless it's someone from the household
 * or a named visitor who doesn't need announcing; never vehicles, animals
 * or motion. Quiet for NOTIFY_QUIET_MS after a notification for the same
 * camera and person, except a ring after a "person" one.
 */
export function shouldNotify(
  e: { kind: CameraKind; occurredAt: string; personId?: string | null; visitorId?: string | null; confirmed?: boolean | null },
  who: Who,
  recent: RecentEvent[],
): boolean {
  if (who.type === "household" || e.confirmed === false) return false;
  let wants: boolean;
  switch (e.kind) {
    case "RING":
    case "PACKAGE":
      wants = true;
      break;
    case "PERSON":
      wants = who.type !== "visitor" || who.status !== "NAMED" || who.notifyOnArrival;
      break;
    default:
      wants = false;
  }
  if (!wants) return false;
  const at = Date.parse(e.occurredAt);
  const samePerson = (r: RecentEvent) => (r.personId ?? null) === (e.personId ?? null) && (r.visitorId ?? null) === (e.visitorId ?? null);
  return !recent.some((r) => {
    if (!r.notified) return false;
    const gap = at - Date.parse(r.occurredAt);
    if (gap < 0 || gap > NOTIFY_QUIET_MS) return false;
    if (e.kind === "RING") return r.kind === "RING"; // the ring after a "person" still goes out
    if (e.kind === "PACKAGE") return r.kind === "PACKAGE";
    return samePerson(r);
  });
}

/** The same kind on the same camera moments ago: HA fired twice for one visit. */
export function sameVisit(e: { kind: CameraKind; occurredAt: string }, recent: RecentEvent[]): RecentEvent | null {
  const at = Date.parse(e.occurredAt);
  return recent.find((r) => r.kind === e.kind && Math.abs(at - Date.parse(r.occurredAt)) <= SAME_VISIT_MS) ?? null;
}

/** Faces to keep for a visitor after a new one is added (oldest dropped). */
export function keepFaces(faceIds: (string | null)[] | null | undefined, added: string | null): { keep: string[]; drop: string[] } {
  const all = [...(faceIds ?? []).filter((f): f is string => !!f), ...(added ? [added] : [])];
  const keep = all.slice(-MAX_VISITOR_FACES);
  return { keep, drop: all.slice(0, all.length - keep.length) };
}

// ── Picking the best frame ──────────────────────────────────────────────────
// Home Assistant reports a detection a moment late (the person may be
// walking away by then), so the picture comes from Unifi Protect's
// recording (HA's /api/unifiprotect/snapshot/… view), not the live frame.
// First the frame EVENT_DELAY_MS before HA's report: when it shows what's
// wanted (a face for people and rings, the box / car / animal Unifi saw),
// that's it. Else the recording is sampled from FRAME_BEFORE_MS before
// that moment to FRAME_AFTER_MS after, each frame scored on what Unifi
// said it saw, and the best one kept: an enrolled face first, then the
// biggest face, then the clearest / biggest person (box, car…), then the
// frame closest to the moment.

/** How long after the moment Unifi detected something Home Assistant's report reaches us (measured with sample_camera_frames). */
export const EVENT_DELAY_MS = 1_000;
// Measured on 13 person events (sample_camera_frames): the best frame was
// within a second of HA's report in 7, 3 to 7 seconds before it in 4, and
// up to 15 seconds before in one; Protect's recording repeats a frame for
// 1-5 seconds, so a frame a second is plenty.
export const FRAME_BEFORE_MS = 14_000;
export const FRAME_AFTER_MS = 3_000;
export const FRAME_COUNT = 18;
/** How long after a moment Protect's recording has it. */
export const RECORDING_DELAY_MS = 3_000;
/** Frames (best by their labels) whose faces are searched. */
export const FACE_FRAMES = 3;

/** ISO times of the frames to sample around the event, evenly from before to after. */
export function frameTimes(atIso: string, count = FRAME_COUNT, before = FRAME_BEFORE_MS, after = FRAME_AFTER_MS): string[] {
  const at = Date.parse(atIso);
  if (count <= 1) return [new Date(at).toISOString()];
  const step = (before + after) / (count - 1);
  return Array.from({ length: count }, (_, i) => new Date(Math.round(at - before + i * step)).toISOString());
}

/** Milliseconds to wait before the last frame is in the recording (0 when it already is). */
export const framesReadyIn = (atIso: string, now = Date.now(), after = FRAME_AFTER_MS) =>
  Math.max(0, Date.parse(atIso) + after + RECORDING_DELAY_MS - now);

const SCORING: Partial<Record<CameraKind, string[]>> = {
  ...CONFIRMING,
  RING: CONFIRMING.PERSON,
  PACKAGE: ["Package", "Box", "Cardboard", "Carton", "Parcel", "Envelope"],
};

/** Whether frames are scored by their labels at all (motion just takes the event's moment). */
export const scoresFrames = (k: CameraKind) => !!SCORING[k];

/**
 * Whether every frame is looked at: where a face is wanted, the best frame
 * matters; vehicles and animals stop at the first frame (closest to the
 * event) that shows one.
 */
export const scansAllFrames = (k: CameraKind) => looksForFaces(k);

/**
 * How well a frame shows what Unifi saw: 0 when it doesn't; else the label's
 * confidence (0-1) plus twice the share of the picture the biggest one
 * takes (a person close to the camera beats one far away).
 */
export function frameScore(kind: CameraKind, labels: ImageLabel[]): number {
  const want = new Set((SCORING[kind] ?? []).map((n) => n.toLowerCase()));
  let best = 0;
  for (const l of labels) {
    if (l.confidence < LABEL_CONFIDENCE || !want.has(l.name.toLowerCase())) continue;
    best = Math.max(best, l.confidence / 100 + 2 * Math.min(1, l.area ?? 0));
  }
  return best;
}

export type ScoredFrame = {
  /** Distance from the event's moment, ms (ties go to the closest). */
  offsetMs: number;
  score: number;
  /** The face search, where one was run on this frame. */
  face?: { faceFound: boolean; enrolledSimilarity: number | null; faceArea: number } | null;
};

/** Index of the frame to keep (see above); -1 for none. */
export function pickFrame(frames: ScoredFrame[]): number {
  const rank = (f: ScoredFrame): number[] => [
    f.face?.enrolledSimilarity ?? -1,
    f.face?.faceFound ? 1 : 0,
    f.face?.faceFound ? f.face.faceArea : 0,
    f.score,
    -Math.abs(f.offsetMs),
  ];
  const beats = (a: number[], b: number[]) => {
    const k = a.findIndex((v, i) => v !== b[i]);
    return k >= 0 && a[k] > b[k];
  };
  let best = -1;
  let bestRank: number[] = [];
  frames.forEach((f, i) => {
    const r = rank(f);
    if (best < 0 || beats(r, bestRank)) {
      best = i;
      bestRank = r;
    }
  });
  return best;
}

/** Whether a frame shows enough to stop looking: a face where one is wanted, else what Unifi saw. */
export function frameShowsEnough(kind: CameraKind, f: { score: number; faceFound: boolean }): boolean {
  if (kind === "RING" || kind === "PERSON") return f.faceFound;
  if (!scoresFrames(kind)) return true;
  return f.score > 0;
}

/** Which frames get a face search: the best few by score, else the few closest to the event. */
export function faceCandidates(frames: ScoredFrame[], n = FACE_FRAMES): number[] {
  const idx = frames.map((_, i) => i);
  const scored = idx.filter((i) => frames[i].score > 0).sort((a, b) => frames[b].score - frames[a].score || Math.abs(frames[a].offsetMs) - Math.abs(frames[b].offsetMs));
  if (scored.length) return scored.slice(0, n);
  return idx.sort((a, b) => Math.abs(frames[a].offsetMs) - Math.abs(frames[b].offsetMs)).slice(0, n);
}

/** The web link a camera event's push opens (the phone maps it, lib/deep-link.ts). */
export const cameraEventLink = (eventId: string) => `/cameras?event=${encodeURIComponent(eventId)}`;

/** Width of the small copy of a camera snapshot the lists show (the full picture is only for the detail). */
export const THUMB_WIDTH = 480;

/** Where a snapshot's small copy is stored, beside it: `<key without extension>.thumb.jpg`. */
export function cameraThumbKey(snapshotKey: string): string {
  const slash = snapshotKey.lastIndexOf("/");
  const dot = snapshotKey.lastIndexOf(".");
  return `${dot > slash ? snapshotKey.slice(0, dot) : snapshotKey}.thumb.jpg`;
}
