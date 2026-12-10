// Trips saved on the phone for offline use (the shared rules and the shape
// of a saved trip are ../../lib/trip-offline.ts).
//
// Each saved trip is a folder in the app's own documents folder (iOS
// encrypts it while the phone is locked): pack.json (the trip, its legs and
// reservations, checklists, the caller's pack list, and the list of files)
// plus the files themselves: the trip's / legs' / reservations' attachments
// and the documents picked for it. Document numbers are kept in the
// keychain, not in pack.json. Sensitive documents are approved with one Duo
// push when saving (fetchDocumentsContent) and open offline with Face ID
// (openOfflineFile).
//
// Checklist ticks made from a saved trip are queued in AsyncStorage and
// sent with manage_checklist_items when the app is online again
// (flushOfflineTicks, run by OfflineTripSync).

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Directory, File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";

import { getClient } from "./amplify";
import { authedFetch } from "./authed-fetch";
import { callOp } from "./ops";
import { fetchFileLinks } from "./file-links";
import { requireLocalAuth } from "./local-auth";
import { listAllPages } from "../../lib/list-all";
import { fetchDocumentsContent, type ContentFetch } from "../../lib/document-content";
import { documentIsSensitive } from "../../lib/documents";
import { isArchived, type Checklist, type ChecklistItem } from "../../lib/checklist";
import {
  OFFLINE_PACK_VERSION,
  documentFileName,
  keepSensitiveFiles,
  localFileName,
  offlineDocumentIds,
  queueTick,
  type OfflineArtifact,
  type OfflineChecklist,
  type OfflineFile,
  type OfflinePackList,
  type OfflineTripPack,
  type PickableDocument,
  type QueuedTick,
} from "../../lib/trip-offline";

const WEB_BASE_URL = process.env.EXPO_PUBLIC_WEB_BASE_URL ?? "https://home.cristinegennaro.com";
const TICKS_KEY = "offline-trips:ticks";
const PACK_FILE = "pack.json";

// ── Folders ───────────────────────────────────────────────────────────────

function rootDir(): Directory {
  const dir = new Directory(Paths.document, "offline-trips");
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function tripDir(tripId: string): Directory {
  return new Directory(rootDir(), tripId.replace(/[^A-Za-z0-9_-]/g, "_"));
}

function numberKey(documentId: string): string {
  return `trip-doc-number.${documentId.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

// ── Reading ───────────────────────────────────────────────────────────────

export async function loadOfflinePack(tripId: string): Promise<OfflineTripPack | null> {
  try {
    const f = new File(tripDir(tripId), PACK_FILE);
    if (!f.exists) return null;
    const pack = JSON.parse(await f.text()) as OfflineTripPack;
    return pack.version === OFFLINE_PACK_VERSION ? pack : null;
  } catch {
    return null;
  }
}

export async function listOfflinePacks(): Promise<OfflineTripPack[]> {
  const out: OfflineTripPack[] = [];
  try {
    for (const entry of rootDir().list()) {
      if (!(entry instanceof Directory)) continue;
      const f = new File(entry, PACK_FILE);
      if (!f.exists) continue;
      try {
        const pack = JSON.parse(await f.text()) as OfflineTripPack;
        if (pack.version === OFFLINE_PACK_VERSION) out.push(pack);
      } catch {
        // A half-written folder: skip it.
      }
    }
  } catch {
    // No folder yet.
  }
  return out.sort((a, b) => a.trip.startDate.localeCompare(b.trip.startDate));
}

export function offlineFileUri(pack: OfflineTripPack, file: OfflineFile): string | null {
  if (!file.localName) return null;
  const f = new File(tripDir(pack.tripId), file.localName);
  return f.exists ? f.uri : null;
}

/** The folder's file:// uri (a WebView needs read access to it to show a file). */
export function offlineTripDirUri(tripId: string): string {
  return tripDir(tripId).uri;
}

export async function removeOfflinePack(tripId: string): Promise<void> {
  const pack = await loadOfflinePack(tripId);
  for (const f of pack?.files ?? []) {
    if (f.documentId) await SecureStore.deleteItemAsync(numberKey(f.documentId)).catch(() => {});
  }
  const dir = tripDir(tripId);
  if (dir.exists) dir.delete();
  const queue = await readTicks();
  await writeTicks(queue.filter((t) => t.tripId !== tripId));
}

// ── Saving ────────────────────────────────────────────────────────────────

export interface SaveOptions {
  /** Vault documents to save with the trip. */
  documentIds: string[];
  /** false = never ask Duo: sensitive documents already saved are kept, new ones skipped (the automatic save). */
  askDuo: boolean;
  auto?: boolean;
  onStatus?: (message: string | null) => void;
}

export interface SaveResult {
  pack: OfflineTripPack;
  /** Files that couldn't be saved, by label. */
  problems: string[];
}

const webFetch: ContentFetch = (path, init) => authedFetch(`${WEB_BASE_URL}${path}`, init);

export async function listTripDocuments(): Promise<(PickableDocument & { documentNumber?: string | null; originalFilename?: string | null; contentType?: string | null; sizeBytes?: number | null })[]> {
  return listAllPages(getClient().models.homeDocument);
}

export async function saveTripOffline(tripId: string, opts: SaveOptions): Promise<SaveResult> {
  const client = getClient();
  const status = opts.onStatus ?? (() => {});
  status("Reading the trip…");
  const [tripRes, legs, reservations, checklists] = await Promise.all([
    client.models.homeTrip.get({ id: tripId }),
    listAllPages<any>(client.models.homeTripLeg, { filter: { tripId: { eq: tripId } } }), // eslint-disable-line @typescript-eslint/no-explicit-any
    listAllPages<any>(client.models.homeTripReservation, { filter: { tripId: { eq: tripId } } }), // eslint-disable-line @typescript-eslint/no-explicit-any
    listAllPages<Checklist>(client.models.homeChecklist, { filter: { entityId: { eq: tripId } } }),
  ]);
  const trip = tripRes.data as OfflineTripPack["trip"] | null;
  if (!trip) throw new Error("This trip no longer exists.");
  const byOrder = (key: string) => (a: any, b: any) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || String(a[key] ?? "").localeCompare(String(b[key] ?? "")); // eslint-disable-line @typescript-eslint/no-explicit-any
  legs.sort(byOrder("departAt"));
  reservations.sort(byOrder("startAt"));

  const lists = checklists.filter((c) => c.entityType === "TRIP" && !isArchived(c)).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));
  const offlineLists: OfflineChecklist[] = await Promise.all(
    lists.map(async (c) => {
      const items = await listAllPages<ChecklistItem>(client.models.homeChecklistItem, { filter: { checklistId: { eq: c.id } }, limit: 1000 });
      return {
        id: c.id,
        name: c.name,
        items: items
          .map((i) => ({ id: i.id, text: i.text, section: i.section ?? null, isDone: !!i.isDone, sortOrder: i.sortOrder ?? 0 }))
          .sort((a, b) => a.sortOrder - b.sortOrder),
      };
    }),
  );

  // Attachments of the trip, its legs and its reservations.
  const parents: { type: string; id: string; label: string }[] = [
    { type: "TRIP", id: tripId, label: "Trip" },
    ...legs.map((l) => ({ type: "TRIP_LEG", id: l.id, label: [l.airline, l.flightNumber].filter(Boolean).join(" ") || "Leg" })),
    ...reservations.map((r) => ({ type: "RESERVATION", id: r.id, label: r.name || "Reservation" })),
  ];
  const attachments = (
    await Promise.all(
      parents.map(async (p) => {
        const rows = await listAllPages<any>(client.models.homeAttachment, { filter: { parentId: { eq: p.id } } }); // eslint-disable-line @typescript-eslint/no-explicit-any
        return rows.filter((a) => a.parentType === p.type).map((a) => ({ ...a, label: p.label }));
      }),
    )
  ).flat();

  const [packList, artifacts] = await Promise.all([loadPackList(tripId), loadArtifacts(tripId)]);

  // Write into a fresh folder next to the old one, then swap, so a failed
  // save leaves the previous copy in place.
  const previous = await loadOfflinePack(tripId);
  const dir = tripDir(tripId);
  const staging = new Directory(rootDir(), `${dir.name}.saving`);
  if (staging.exists) staging.delete();
  staging.create({ intermediates: true, idempotent: true });

  const files: OfflineFile[] = [];
  const problems: string[] = [];

  status(attachments.length ? `Saving ${attachments.length} file${attachments.length === 1 ? "" : "s"}…` : null);
  const isUrl = (k: string) => /^https?:\/\//i.test(k);
  const keys = attachments.map((a) => a.s3Key).filter((k: string) => k && !isUrl(k));
  const links = keys.length ? (await fetchFileLinks(keys)).links : {};
  for (const a of attachments) {
    const file: OfflineFile = {
      id: `att:${a.id}`,
      kind: "attachment",
      label: a.label,
      filename: a.caption?.trim() || a.filename,
      contentType: a.contentType ?? null,
      localName: null,
      sizeBytes: a.sizeBytes ?? null,
      sensitive: false,
    };
    const url = isUrl(a.s3Key) ? a.s3Key : links[a.s3Key];
    file.localName = await download(url, staging, localFileName({ id: file.id, filename: a.filename }), (e) => (file.error = e));
    if (!file.localName) problems.push(file.filename);
    files.push(file);
  }

  // Vault documents: the ones picked here plus every one linked to the trip.
  const wanted = offlineDocumentIds(opts.documentIds, trip as { documentIds?: (string | null)[] | null });
  if (wanted.length) {
    const all = await listTripDocuments();
    const docs = wanted.map((id) => all.find((d) => d.id === id)).filter((d): d is NonNullable<typeof d> => !!d);
    const kept = opts.askDuo ? [] : keepSensitiveFiles(previous?.files, wanted);
    const keptIds = new Set(kept.map((f) => f.documentId));
    const toFetch = docs.filter((d) => !keptIds.has(d.id) && (opts.askDuo || !documentIsSensitive(d)));
    // Sensitive files kept from the last save: copy them over.
    for (const f of kept) {
      if (f.localName) {
        const src = new File(dir, f.localName);
        if (src.exists) src.copy(new File(staging, f.localName));
      }
      files.push(f);
    }
    if (toFetch.length) {
      const sensitiveCount = toFetch.filter((d) => documentIsSensitive(d)).length;
      status(sensitiveCount ? "Sending a Duo push…" : "Saving documents…");
      const res = await fetchDocumentsContent(
        toFetch.map((d) => d.id),
        {
          fetch: webFetch,
          download: true,
          onDuoPush: () => status(`Approve the Duo push on your phone to save ${sensitiveCount} sensitive document${sensitiveCount === 1 ? "" : "s"}…`),
        },
      );
      if (!res.ok) {
        if (staging.exists) staging.delete();
        throw new Error(res.reason === "denied" ? `Not approved. ${res.error}` : res.error);
      }
      status("Saving documents…");
      for (const d of toFetch) {
        const content = res.contents[d.id];
        const sensitive = documentIsSensitive(d);
        const file: OfflineFile = {
          id: `doc:${d.id}`,
          kind: "document",
          label: d.title,
          filename: documentFileName(d),
          contentType: d.contentType ?? null,
          localName: null,
          sizeBytes: d.sizeBytes ?? null,
          sensitive,
          documentId: d.id,
          hasNumber: !!content?.documentNumber,
          expiresDate: d.expiresDate ?? null,
        };
        if (!content) {
          file.error = res.failed[d.id] ?? "Couldn't get it";
          problems.push(d.title);
        } else {
          if (content.documentNumber) {
            await SecureStore.setItemAsync(numberKey(d.id), content.documentNumber, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
          }
          if (content.url) {
            file.localName = await download(content.url, staging, localFileName(file), (e) => (file.error = e));
            if (!file.localName) problems.push(d.title);
          }
        }
        files.push(file);
      }
    }
    // Sensitive ones left out of an automatic save and never saved before.
    for (const d of docs) {
      if (files.some((f) => f.documentId === d.id)) continue;
      files.push({ id: `doc:${d.id}`, kind: "document", label: d.title, filename: documentFileName(d), contentType: d.contentType ?? null, localName: null, sizeBytes: d.sizeBytes ?? null, sensitive: true, documentId: d.id, expiresDate: d.expiresDate ?? null, error: "Needs Duo: save the trip again from its screen" });
    }
  }
  // Numbers of documents no longer picked.
  for (const f of previous?.files ?? []) {
    if (f.documentId && !wanted.includes(f.documentId)) await SecureStore.deleteItemAsync(numberKey(f.documentId)).catch(() => {});
  }

  const pack: OfflineTripPack = {
    version: OFFLINE_PACK_VERSION,
    tripId,
    savedAt: new Date().toISOString(),
    // What the person picked; documents linked to the trip are added on every save.
    documentIds: [...new Set(opts.documentIds)],
    auto: opts.auto ?? false,
    trip,
    legs,
    reservations,
    checklists: offlineLists,
    packList,
    files,
    artifacts,
  };
  new File(staging, PACK_FILE).write(JSON.stringify(pack));
  if (dir.exists) dir.delete();
  staging.rename(dir.name);
  status(null);
  return { pack, problems };
}

async function download(url: string | undefined, dir: Directory, name: string, onError: (e: string) => void): Promise<string | null> {
  if (!url) {
    onError("No link to the file");
    return null;
  }
  try {
    await File.downloadFileAsync(url, new File(dir, name), { idempotent: true });
    return name;
  } catch (e) {
    onError(e instanceof Error ? e.message : String(e));
    return null;
  }
}

async function loadPackList(tripId: string): Promise<OfflinePackList | null> {
  try {
    const r = await callOp("get_trip_plan", { tripId });
    if ("error" in r) return null;
    const plan = r.result;
    if (plan.status !== "READY") return null;
    return {
      counts: plan.counts ?? null,
      pieces: (plan.packingList ?? []).map((p) => ({
        name: p.name ?? "Piece",
        category: p.category ?? null,
        copies: p.copiesToPack,
        packed: p.packed,
      })),
      looks: (plan.looks ?? []).map((l) => ({ date: l.date, title: l.title, pieces: l.pieces })),
    };
  } catch {
    return null;
  }
}

async function loadArtifacts(tripId: string): Promise<OfflineArtifact[]> {
  try {
    const r = await callOp("list_notes", { parentType: "TRIP", parentId: tripId, withPageState: true, limit: 100 });
    if ("error" in r) return [];
    return r.result.notes.map((n) => ({
      id: n.id,
      title: n.title ?? null,
      format: n.format === "page" ? "PAGE" : "MARKDOWN",
      content: n.content,
      pageState: n.pageState ?? null,
    }));
  } catch {
    return [];
  }
}

// ── Opening files and numbers ─────────────────────────────────────────────

/** Face ID for a sensitive file or number. Offline there is no Duo to fall back on. */
export async function unlockSensitive(prompt: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await requireLocalAuth({ promptMessage: prompt });
  if (r.ok) return { ok: true };
  if (r.reason === "cancelled") return { ok: false, error: "Cancelled" };
  if (r.reason === "unavailable") return { ok: false, error: "Face ID isn't set up on this phone, so saved sensitive documents can't be opened." };
  return { ok: false, error: "Face ID didn't match." };
}

export async function offlineDocumentNumber(file: OfflineFile): Promise<string | null> {
  if (!file.documentId || !file.hasNumber) return null;
  return SecureStore.getItemAsync(numberKey(file.documentId));
}

// ── Checklist ticks made offline ──────────────────────────────────────────

async function readTicks(): Promise<QueuedTick[]> {
  try {
    const raw = await AsyncStorage.getItem(TICKS_KEY);
    return raw ? (JSON.parse(raw) as QueuedTick[]) : [];
  } catch {
    return [];
  }
}

async function writeTicks(queue: QueuedTick[]): Promise<void> {
  await AsyncStorage.setItem(TICKS_KEY, JSON.stringify(queue));
}

export async function queuedTicks(tripId?: string): Promise<QueuedTick[]> {
  const q = await readTicks();
  return tripId ? q.filter((t) => t.tripId === tripId) : q;
}

export async function queueOfflineTick(tick: Omit<QueuedTick, "at">): Promise<void> {
  await writeTicks(queueTick(await readTicks(), { ...tick, at: new Date().toISOString() }));
}

/** Sends queued ticks. Network failures stay queued; items or lists deleted meanwhile are dropped. */
export async function flushOfflineTicks(): Promise<number> {
  const queue = await readTicks();
  if (queue.length === 0) return 0;
  const results = new Map<string, "sent" | "retry" | "drop">();
  let sent = 0;
  for (const t of queue) {
    try {
      const r = await callOp("manage_checklist_items", { action: "toggle", checklistId: t.checklistId, itemId: t.itemId, done: t.done });
      if ("error" in r) {
        results.set(t.itemId, /network|fetch|timed? ?out|offline/i.test(r.error) ? "retry" : "drop");
      } else {
        results.set(t.itemId, "sent");
        sent++;
      }
    } catch {
      results.set(t.itemId, "retry");
    }
  }
  // Ticks queued while sending are kept too.
  const now = await readTicks();
  const done = new Set(queue.filter((t) => results.get(t.itemId) !== "retry").map((t) => `${t.itemId}@${t.at}`));
  await writeTicks(now.filter((t) => !done.has(`${t.itemId}@${t.at}`)));
  return sent;
}
