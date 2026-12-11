// The Lambda side of cameras (ctx.cameras, lib/ops/context.ts): a camera's
// current frame from Home Assistant (/api/camera_proxy over Nabu Casa) and
// face searches in Rekognition. Enrolled household faces live in the photos
// collection (home-hub-faces); visitors in their own (home-hub-visitors),
// so a stranger's face never shows up among photos.

import {
  DeleteFacesCommand,
  DetectLabelsCommand,
  DetectProtectiveEquipmentCommand,
  IndexFacesCommand,
  ListFacesCommand,
  RekognitionClient,
  SearchFacesByImageCommand,
} from "@aws-sdk/client-rekognition";
import { sendExpoPush } from "./expo-push";
import { FACE_MATCH, VISITOR_MATCH } from "./cameras";
import type { FaceSearch, OpCameras } from "./ops/context";

export const VISITOR_COLLECTION_ID = "home-hub-visitors";
export const ENROLLED_COLLECTION_ID = "home-hub-faces";

const NO_FACE: FaceSearch = { faceFound: false, matches: [] };

/** Rekognition answers "no face in the image" with an InvalidParameterException. */
const noFaceError = (e: unknown) => (e as { name?: string })?.name === "InvalidParameterException";

export function createCameraServices(opts: {
  hassBaseUrl?: string;
  hassToken?: string;
  /** HA's UniFi Protect config entry (or NVR) id; looked up when missing. */
  protectNvrId?: string;
  enrolledCollection?: string;
  visitorCollection?: string;
  rekognition?: RekognitionClient;
  withPush?: boolean;
  /** The home-hub bucket: enrolling a stored picture's face reads it there (S3Object). */
  bucket?: string;
}): OpCameras {
  const rek = opts.rekognition ?? new RekognitionClient({});
  const enrolled = opts.enrolledCollection ?? ENROLLED_COLLECTION_ID;
  const visitors = opts.visitorCollection ?? VISITOR_COLLECTION_ID;

  async function search(collection: string, image: Buffer, threshold = FACE_MATCH): Promise<FaceSearch> {
    try {
      const out = await rek.send(
        new SearchFacesByImageCommand({ CollectionId: collection, Image: { Bytes: new Uint8Array(image) }, MaxFaces: 10, FaceMatchThreshold: threshold, QualityFilter: "AUTO" }),
      );
      const matches = (out.FaceMatches ?? [])
        .filter((m) => m.Face?.FaceId)
        .map((m) => ({ faceId: m.Face!.FaceId!, similarity: m.Similarity ?? 0 }))
        .sort((a, b) => b.similarity - a.similarity);
      const box = out.SearchedFaceBoundingBox;
      return { faceFound: !!box, matches, faceArea: box ? (box.Width ?? 0) * (box.Height ?? 0) : 0 };
    } catch (e) {
      if (noFaceError(e)) return NO_FACE;
      throw e;
    }
  }

  const services: OpCameras = {
    searchEnrolled: (image) => search(enrolled, image),
    searchVisitors: (image) => search(visitors, image, VISITOR_MATCH),
    async indexVisitor(image) {
      const out = await rek.send(
        new IndexFacesCommand({ CollectionId: visitors, Image: { Bytes: new Uint8Array(image) }, MaxFaces: 1, QualityFilter: "AUTO", DetectionAttributes: [] }),
      );
      return out.FaceRecords?.[0]?.Face?.FaceId ?? null;
    },
    async detectLabels(image) {
      const out = await rek.send(new DetectLabelsCommand({ Image: { Bytes: new Uint8Array(image) }, MaxLabels: 30, MinConfidence: 50 }));
      return (out.Labels ?? [])
        .filter((l) => l.Name)
        .map((l) => {
          const areas = (l.Instances ?? []).map((i) => (i.BoundingBox?.Width ?? 0) * (i.BoundingBox?.Height ?? 0));
          return { name: l.Name!, confidence: l.Confidence ?? 0, ...(areas.length ? { area: Math.max(...areas) } : {}) };
        });
    },
    async detectPeople(image) {
      const out = await rek.send(new DetectProtectiveEquipmentCommand({ Image: { Bytes: new Uint8Array(image) } }));
      return (out.Persons ?? []).map((p) => ({
        confidence: p.Confidence ?? 0,
        area: (p.BoundingBox?.Width ?? 0) * (p.BoundingBox?.Height ?? 0),
        face: (p.BodyParts ?? []).some((b) => b.Name === "FACE"),
      }));
    },
    async deleteVisitorFaces(faceIds) {
      const ids = faceIds.filter(Boolean);
      if (ids.length) await rek.send(new DeleteFacesCommand({ CollectionId: visitors, FaceIds: ids }));
    },
  };

  // The household's enrolled faces (the photos collection): adding a face
  // from a stored picture (a camera snapshot, a photo) and rebuilding it.
  if (opts.bucket) {
    const bucket = opts.bucket;
    services.indexEnrolled = async (key, maxFaces = 1) => {
      try {
        const out = await rek.send(
          new IndexFacesCommand({ CollectionId: enrolled, Image: { S3Object: { Bucket: bucket, Name: key } }, MaxFaces: maxFaces, QualityFilter: "AUTO", DetectionAttributes: [] }),
        );
        return (out.FaceRecords ?? [])
          .filter((r) => r.Face?.FaceId)
          .map((r) => ({
            faceId: r.Face!.FaceId!,
            confidence: r.Face!.Confidence ?? 0,
            box: { Width: r.Face!.BoundingBox?.Width ?? 0, Height: r.Face!.BoundingBox?.Height ?? 0, Left: r.Face!.BoundingBox?.Left ?? 0, Top: r.Face!.BoundingBox?.Top ?? 0 },
          }));
      } catch (e) {
        if (noFaceError(e) || (e as { name?: string })?.name === "InvalidImageFormatException") return [];
        throw e;
      }
    };
    services.deleteEnrolledFaces = async (faceIds) => {
      const ids = faceIds.filter(Boolean);
      for (let i = 0; i < ids.length; i += 1000) await rek.send(new DeleteFacesCommand({ CollectionId: enrolled, FaceIds: ids.slice(i, i + 1000) }));
    };
    services.enrolledFaceIds = async () => {
      const ids = new Set<string>();
      let token: string | undefined;
      do {
        const out = await rek.send(new ListFacesCommand({ CollectionId: enrolled, MaxResults: 4096, NextToken: token }));
        for (const f of out.Faces ?? []) if (f.FaceId) ids.add(f.FaceId);
        token = out.NextToken;
      } while (token);
      return ids;
    };
  }

  if (opts.hassBaseUrl && opts.hassToken) {
    const base = opts.hassBaseUrl.replace(/\/+$/, "");
    const token = opts.hassToken;
    services.snapshot = async (camera) => {
      if (!/^camera\.[a-z0-9_]+$/.test(camera)) throw new Error(`"${camera}" isn't a camera entity`);
      const res = await fetch(`${base}/api/camera_proxy/${camera}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Home Assistant snapshot of ${camera}: HTTP ${res.status}`);
      const contentType = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim();
      return { data: Buffer.from(await res.arrayBuffer()), contentType };
    };
    // Unifi Protect's NVR, as HA's unifiprotect views take it: its config
    // entry id (looked up once; HASS_PROTECT_NVR_ID overrides).
    let nvr: Promise<string> | null = opts.protectNvrId ? Promise.resolve(opts.protectNvrId) : null;
    const nvrId = () =>
      (nvr ??= (async () => {
        const res = await fetch(`${base}/api/config/config_entries/entry?domain=unifiprotect`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`Home Assistant config entries: HTTP ${res.status} (set HASS_PROTECT_NVR_ID)`);
        const entries = (await res.json()) as { entry_id?: string; state?: string }[];
        const entry = entries.find((e) => e.state === "loaded") ?? entries[0];
        if (!entry?.entry_id) throw new Error("Home Assistant has no UniFi Protect integration");
        return entry.entry_id;
      })().catch((err) => {
        nvr = null;
        throw err;
      }));
    services.frameAt = async (camera, atIso, frameOpts) => {
      if (!/^camera\.[a-z0-9_]+$/.test(camera)) throw new Error(`"${camera}" isn't a camera entity`);
      const at = new Date(atIso).toISOString();
      const url = `${base}/api/unifiprotect/snapshot/${encodeURIComponent(await nvrId())}/${camera}/${encodeURIComponent(at)}${frameOpts?.width ? `?width=${Math.round(frameOpts.width)}` : ""}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`Protect frame of ${camera} at ${at}: HTTP ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer());
      if (!data.length) throw new Error(`Protect sent an empty frame of ${camera} at ${at}`);
      return { data, contentType: (res.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim() };
    };
  }
  if (opts.withPush) {
    services.push = async (messages) => {
      const tickets = await sendExpoPush(messages);
      const bad = tickets.filter((t) => t.status === "error").length;
      if (bad) console.warn(`cameras: ${bad}/${tickets.length} push tickets failed`);
    };
  }
  return services;
}
