// A trip saved on the phone for offline use ("Save for offline" on the
// phone's trip screen; mobile/lib/trip-offline.ts does the saving, the
// files and the screens). This file is the platform-free part, shared so
// it can be tested: what a saved trip holds, which documents it picks by
// default, checklist ticks made offline (queued, sent when back online),
// and when a trip is saved / refreshed / deleted on its own.
//
// Sensitive documents (passports, IDs) are approved with ONE Duo push when
// the trip is saved (POST /api/documents/approval) and opened offline with
// Face ID only. The automatic save never asks Duo: it saves the rest and
// keeps sensitive files already saved.

export const OFFLINE_PACK_VERSION = 1;

/** A trip starting within this many days is saved on its own (without sensitive documents). */
export const AUTO_SAVE_DAYS_BEFORE = 2;
/** A saved trip is refreshed at most this often while online. */
export const REFRESH_EVERY_MS = 60 * 60 * 1000;
/** A saved trip is deleted this many days after it ends. */
export const DELETE_DAYS_AFTER = 1;

export interface OfflineFile {
  /** Stable id: "att:<attachmentId>" or "doc:<documentId>". */
  id: string;
  kind: "attachment" | "document";
  /** What it belongs to, for the list: "Trip", "AA 100", "Hotel Arts", "Passport". */
  label: string;
  filename: string;
  contentType: string | null;
  /** Name of the file in the trip's folder on the phone; null = not downloaded (number only, or it failed). */
  localName: string | null;
  sizeBytes: number | null;
  /** Opens with Face ID offline. */
  sensitive: boolean;
  /** Vault documents: title, number (kept in the keychain when sensitive, never in the pack), expiry. */
  documentId?: string;
  hasNumber?: boolean;
  expiresDate?: string | null;
  /** Why it isn't saved, when it failed. */
  error?: string;
}

export interface OfflineChecklist {
  id: string;
  name: string;
  items: { id: string; text: string; section: string | null; isDone: boolean; sortOrder: number }[];
}

export interface OfflinePackList {
  counts: string | null;
  pieces: { name: string; category: string | null; copies: number; packed: boolean }[];
  looks: { date: string | null; title: string; pieces: string[] }[];
}

export interface OfflineTripPack {
  version: number;
  tripId: string;
  savedAt: string; // ISO
  /** The documents picked for this trip (kept so a refresh saves the same ones). */
  documentIds: string[];
  /** Saved by the app on its own rather than by the person. */
  auto: boolean;
  // The rows as the app reads them (Trip / TripLeg / TripReservation), kept loose here.
  trip: { id: string; name: string; startDate: string; endDate: string; participantIds?: (string | null)[] | null } & Record<string, unknown>;
  legs: Record<string, unknown>[];
  reservations: Record<string, unknown>[];
  checklists: OfflineChecklist[];
  packList: OfflinePackList | null;
  files: OfflineFile[];
  /** The trip's artifacts (its own notes and the linked ones), text as saved. */
  artifacts?: OfflineArtifact[];
}

export interface OfflineArtifact {
  id: string;
  title: string | null;
  format: "MARKDOWN" | "PAGE";
  content: string;
  pageState?: unknown;
}

/** Every document to save: the ones picked plus the ones linked to the trip. */
export function offlineDocumentIds(picked: string[], trip: { documentIds?: (string | null)[] | null }): string[] {
  return [...new Set([...picked, ...(trip.documentIds ?? []).filter((x): x is string => !!x)])];
}

// ── Default document picks ────────────────────────────────────────────────

export interface PickableDocument {
  id: string;
  title: string;
  type?: string | null;
  scope?: string | null;
  ownerPersonId?: string | null;
  s3Key?: string | null;
  expiresDate?: string | null;
  isSensitive?: boolean | null;
}

const TRAVEL_TYPES = new Set(["ID", "TRAVEL"]);

/**
 * Documents offered for a trip. With documents linked to the trip, those
 * (and only those start ticked). Otherwise travel ones first: IDs and travel documents
 * of the trip's people (anyone's when the trip names nobody) and the
 * household's travel documents. `picked` is what starts ticked: those of
 * them that haven't expired before the trip ends.
 */
export function tripDocumentChoices(
  docs: PickableDocument[],
  trip: { startDate: string; endDate: string; participantIds?: (string | null)[] | null; documentIds?: (string | null)[] | null },
): { offered: PickableDocument[]; picked: string[] } {
  // Documents linked to the trip (set_trip_links) win: they're offered
  // first and are what starts ticked.
  const linked = (trip.documentIds ?? []).filter((x): x is string => !!x);
  if (linked.length > 0) {
    const has = new Set(linked);
    const offered = [...docs].sort((a, b) => Number(has.has(b.id)) - Number(has.has(a.id)) || a.title.localeCompare(b.title));
    return { offered, picked: offered.filter((d) => has.has(d.id)).map((d) => d.id) };
  }
  const people = new Set((trip.participantIds ?? []).filter((x): x is string => !!x));
  const forTrip = (d: PickableDocument) =>
    TRAVEL_TYPES.has(d.type ?? "") &&
    (d.scope === "HOUSEHOLD" || !d.ownerPersonId || people.size === 0 || people.has(d.ownerPersonId));
  const valid = (d: PickableDocument) => !d.expiresDate || d.expiresDate >= trip.endDate;
  const offered = [...docs].sort((a, b) => Number(forTrip(b)) - Number(forTrip(a)) || a.title.localeCompare(b.title));
  return { offered, picked: offered.filter((d) => forTrip(d) && valid(d)).map((d) => d.id) };
}

// ── Checklist ticks made offline ──────────────────────────────────────────

export interface QueuedTick {
  tripId: string;
  checklistId: string;
  itemId: string;
  done: boolean;
  at: string; // ISO
}

/** Adds a tick; the latest one for an item replaces any earlier one. */
export function queueTick(queue: QueuedTick[], tick: QueuedTick): QueuedTick[] {
  return [...queue.filter((t) => t.itemId !== tick.itemId), tick];
}

/** The saved checklists with the ticks not yet sent shown on them. */
export function withQueuedTicks(checklists: OfflineChecklist[], queue: QueuedTick[]): OfflineChecklist[] {
  const byItem = new Map(queue.map((t) => [t.itemId, t.done]));
  if (byItem.size === 0) return checklists;
  return checklists.map((c) => ({
    ...c,
    items: c.items.map((i) => (byItem.has(i.id) ? { ...i, isDone: byItem.get(i.id)! } : i)),
  }));
}

// ── When it happens on its own ────────────────────────────────────────────

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The trip starts within AUTO_SAVE_DAYS_BEFORE days (or is under way) and the person is on it. */
export function shouldAutoSave(
  trip: { startDate: string; endDate: string; participantIds?: (string | null)[] | null },
  today: string,
  personId: string | null,
): boolean {
  if (!trip.startDate || !trip.endDate) return false;
  const people = (trip.participantIds ?? []).filter(Boolean);
  if (people.length > 0 && (!personId || !people.includes(personId))) return false;
  return today >= addDays(trip.startDate, -AUTO_SAVE_DAYS_BEFORE) && today <= trip.endDate;
}

/** The trip ended more than DELETE_DAYS_AFTER days ago. */
export function packExpired(pack: Pick<OfflineTripPack, "trip">, today: string): boolean {
  return !!pack.trip.endDate && today > addDays(pack.trip.endDate, DELETE_DAYS_AFTER);
}

export function needsRefresh(pack: Pick<OfflineTripPack, "savedAt">, now: number = Date.now()): boolean {
  return now - Date.parse(pack.savedAt) >= REFRESH_EVERY_MS;
}

// ── Files ─────────────────────────────────────────────────────────────────

/** A safe, unique file name in the trip's folder: "<id>-<name>". */
export function localFileName(file: Pick<OfflineFile, "id" | "filename">): string {
  const id = file.id.replace(/[^A-Za-z0-9_-]/g, "_");
  const name = (file.filename || "file").replace(/[/\\:*?"<>|\r\n]+/g, "_").slice(-80);
  return `${id}-${name}`;
}

/** File name from an S3 key or the document's own. */
export function documentFileName(doc: { title: string; s3Key?: string | null; originalFilename?: string | null }): string {
  return doc.originalFilename?.trim() || doc.s3Key?.split("/").pop() || doc.title;
}

/**
 * On a refresh that can't ask Duo: a sensitive document already saved is
 * kept as it is (file and number), so the automatic refresh never loses it.
 */
export function keepSensitiveFiles(previous: OfflineFile[] | undefined, documentIds: string[]): OfflineFile[] {
  const want = new Set(documentIds);
  return (previous ?? []).filter((f) => f.kind === "document" && f.sensitive && f.documentId && want.has(f.documentId) && (f.localName || f.hasNumber));
}

export function formatSavedAgo(savedAt: string, now: number = Date.now()): string {
  const mins = Math.max(0, Math.round((now - Date.parse(savedAt)) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

export function formatBytes(n: number | null | undefined): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
