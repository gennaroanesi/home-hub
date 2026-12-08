// Rebuilding the household's enrolled faces (the photos collection,
// home-hub-faces) when its faces are gone: the collection was recreated
// empty on 2026-10-26, so homePersonFace / homePhotoFace rows pointed at
// FaceIds Rekognition no longer has and nobody was recognized (the doorbell
// took the household for visitors). Each photo whose faces are missing is
// indexed again; a new face takes the place of the old one whose box it
// covers (`matchBoxes`), and every row pointing at the old FaceId gets the
// new one. Enrolled faces come first (their photos, then every photo face
// matched to them), then the photos' unnamed faces (kept for /admin/faces).
// Idempotent: a FaceId still in the collection is left alone, so a run that
// runs out of time is just started again (the agent Lambda does it itself).

import { z } from "zod/v4";
import { listAllPages } from "../list-all";
import type { FaceBox, OpContext } from "./context";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Overlap of two face boxes (intersection over union, 0-1). */
export function boxOverlap(a: FaceBox, b: FaceBox): number {
  const x = Math.max(0, Math.min(a.Left + a.Width, b.Left + b.Width) - Math.max(a.Left, b.Left));
  const y = Math.max(0, Math.min(a.Top + a.Height, b.Top + b.Height) - Math.max(a.Top, b.Top));
  const inter = x * y;
  const union = a.Width * a.Height + b.Width * b.Height - inter;
  return union > 0 ? inter / union : 0;
}

/** Overlap from which a re-indexed face is the same one. */
export const SAME_FACE_OVERLAP = 0.3;

/** Old faces (by their box) ← new faces, best overlap first, each new face used once. */
export function matchBoxes(wanted: { oldId: string; box: FaceBox }[], found: { faceId: string; box: FaceBox }[]): Map<string, string> {
  const pairs = wanted
    .flatMap((w) => found.map((f) => ({ oldId: w.oldId, faceId: f.faceId, overlap: boxOverlap(w.box, f.box) })))
    .filter((p) => p.overlap >= SAME_FACE_OVERLAP)
    .sort((a, b) => b.overlap - a.overlap);
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const p of pairs) {
    if (out.has(p.oldId) || used.has(p.faceId)) continue;
    out.set(p.oldId, p.faceId);
    used.add(p.faceId);
  }
  return out;
}

export function parseBox(raw: unknown): FaceBox | null {
  let v: any = raw;
  for (let i = 0; i < 2 && typeof v === "string"; i++) {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object") return null;
  const box = { Width: Number(v.Width), Height: Number(v.Height), Left: Number(v.Left), Top: Number(v.Top) };
  return Object.values(box).every(Number.isFinite) && box.Width > 0 && box.Height > 0 ? box : null;
}

type PersonFace = { id: string; personId: string; rekognitionFaceId: string; enrolledFromPhotoId?: string | null };
type PhotoFace = { id: string; photoId: string; personId?: string | null; rekognitionFaceId?: string | null; boundingBox?: unknown };
export type RebuildJob = { photoId: string; wanted: { oldId: string; box: FaceBox }[] };

/**
 * What to index again: the photos of enrolled faces that are gone (`enrolled`),
 * then each photo with unnamed faces that are gone (`candidates`). `lost` are
 * enrollments with no photo face to find them by.
 */
export function planFaceRebuild(personFaces: PersonFace[], photoFaces: PhotoFace[], existing: Set<string>): { enrolled: RebuildJob[]; candidates: RebuildJob[]; lost: PersonFace[] } {
  const gone = (id?: string | null): id is string => !!id && !existing.has(id);
  const enrolledIds = new Set(personFaces.map((f) => f.rekognitionFaceId));
  const jobs = (list: { photoId: string; oldId: string; box: FaceBox }[]) => {
    const by = new Map<string, RebuildJob>();
    for (const w of list) {
      const job = by.get(w.photoId) ?? { photoId: w.photoId, wanted: [] };
      if (!job.wanted.some((x) => x.oldId === w.oldId)) job.wanted.push({ oldId: w.oldId, box: w.box });
      by.set(w.photoId, job);
    }
    return [...by.values()];
  };
  const lost: PersonFace[] = [];
  const enrolledWanted: { photoId: string; oldId: string; box: FaceBox }[] = [];
  for (const pf of personFaces.filter((f) => gone(f.rekognitionFaceId))) {
    const src = pf.enrolledFromPhotoId ? photoFaces.find((r) => r.photoId === pf.enrolledFromPhotoId && r.rekognitionFaceId === pf.rekognitionFaceId) : null;
    const box = src ? parseBox(src.boundingBox) : null;
    if (!src || !box) lost.push(pf);
    else enrolledWanted.push({ photoId: src.photoId, oldId: pf.rekognitionFaceId, box });
  }
  const candidateWanted = photoFaces
    .filter((r) => gone(r.rekognitionFaceId) && !enrolledIds.has(r.rekognitionFaceId!))
    .map((r) => ({ photoId: r.photoId, oldId: r.rekognitionFaceId!, box: parseBox(r.boundingBox) }))
    .filter((w): w is { photoId: string; oldId: string; box: FaceBox } => !!w.box);
  return { enrolled: jobs(enrolledWanted), candidates: jobs(candidateWanted), lost };
}

export type RebuildResult = {
  done: boolean;
  enrolledFaces: number;
  enrolledRebuilt: number;
  enrolledLost: number;
  photosIndexed: number;
  photosLeft: number;
  facesRestored: number;
  rowsUpdated: number;
};

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

/** Runs the rebuild until done or `deadline` (ms since epoch); call again to go on. */
export async function rebuildFaceCollection(ctx: OpContext, opts: { deadline: number; dryRun?: boolean }): Promise<RebuildResult> {
  const cams = ctx.cameras;
  if (!cams?.indexEnrolled || !cams.enrolledFaceIds || !cams.deleteEnrolledFaces) throw new OpError("Rebuilding the face collection isn't available here");
  const [personFaces, photoFaces, existing] = await Promise.all([
    listAllPages<PersonFace>(ctx.client.models.homePersonFace),
    listAllPages<PhotoFace>(ctx.client.models.homePhotoFace),
    cams.enrolledFaceIds(),
  ]);
  const plan = planFaceRebuild(personFaces, photoFaces, existing);
  const result: RebuildResult = {
    done: false,
    enrolledFaces: personFaces.length,
    enrolledRebuilt: 0,
    enrolledLost: plan.lost.length,
    photosIndexed: 0,
    photosLeft: plan.enrolled.length + plan.candidates.length,
    facesRestored: 0,
    rowsUpdated: 0,
  };
  if (opts.dryRun) return { ...result, done: !result.photosLeft };
  if (plan.lost.length) console.warn(`[faces] ${plan.lost.length} enrolled face(s) have no photo face to rebuild from: ${plan.lost.map((f) => f.id).join(", ")}`);

  const photos = new Map<string, any>();
  const photoOf = async (id: string) => {
    if (!photos.has(id)) photos.set(id, (await ctx.client.models.homePhoto.get({ id })).data ?? null);
    return photos.get(id);
  };
  const update = async (model: "homePersonFace" | "homePhotoFace", id: string, rekognitionFaceId: string) => {
    const { errors } = await ctx.client.models[model].update({ id, rekognitionFaceId });
    if (errors?.length) throw new Error(`${model} ${id}: ${errors[0].message}`);
    result.rowsUpdated++;
  };
  /** Indexes one photo again; old FaceId → new for the faces it found. */
  const reindex = async (job: RebuildJob): Promise<Map<string, string>> => {
    result.photosLeft--;
    const photo = await photoOf(job.photoId);
    if (!photo?.s3key || (photo.contentType && !["image/jpeg", "image/jpg", "image/png"].includes(photo.contentType))) return new Map();
    const found = await cams.indexEnrolled!(photo.s3key, 20).catch((err) => {
      console.warn(`[faces] couldn't index photo ${job.photoId}: ${err?.message ?? err}`);
      return [];
    });
    const map = matchBoxes(job.wanted, found);
    const used = new Set(map.values());
    const extra = found.filter((f) => !used.has(f.faceId)).map((f) => f.faceId);
    if (extra.length) await cams.deleteEnrolledFaces!(extra);
    result.photosIndexed++;
    result.facesRestored += map.size;
    return map;
  };

  // 1. Enrolled faces: their photos, then the person rows and every photo face matched to them.
  const enrolledMap = new Map<string, string>();
  await mapLimit(plan.enrolled, 4, async (job) => {
    if (Date.now() > opts.deadline) return;
    for (const [oldId, newId] of await reindex(job)) enrolledMap.set(oldId, newId);
  });
  for (const pf of personFaces) {
    const newId = enrolledMap.get(pf.rekognitionFaceId);
    if (newId) {
      await update("homePersonFace", pf.id, newId);
      result.enrolledRebuilt++;
    }
  }
  await mapLimit(
    photoFaces.filter((r) => r.rekognitionFaceId && enrolledMap.has(r.rekognitionFaceId)),
    8,
    (r) => update("homePhotoFace", r.id, enrolledMap.get(r.rekognitionFaceId!)!),
  );
  if (result.photosLeft > plan.candidates.length) return result; // out of time among enrolled photos

  // 2. Unnamed faces, kept so /admin/faces can still enroll them.
  await mapLimit(plan.candidates, 4, async (job) => {
    if (Date.now() > opts.deadline) return;
    const map = await reindex(job);
    for (const r of photoFaces.filter((x) => x.photoId === job.photoId && x.rekognitionFaceId && map.has(x.rekognitionFaceId))) {
      await update("homePhotoFace", r.id, map.get(r.rekognitionFaceId!)!);
    }
  });
  result.done = result.photosLeft === 0;
  return result;
}

const ResultOut = z.object({
  started: z.boolean().describe("Running in the background (the result is in the logs)"),
  done: z.boolean(),
  enrolledFaces: z.number(),
  enrolledRebuilt: z.number(),
  enrolledLost: z.number().describe("Enrolled faces with no photo face to rebuild them from"),
  photosIndexed: z.number(),
  photosLeft: z.number(),
  facesRestored: z.number(),
  rowsUpdated: z.number(),
});

export const rebuildFaceCollectionOp = defineOp({
  name: "rebuild_face_collection",
  domain: "cameras",
  access: "write",
  description:
    "Maintenance: puts the household's enrolled faces (and the photos' unnamed ones) back into Rekognition when its collection lost them, by indexing their photos again and pointing the face rows at the new FaceIds. Safe to run again: faces still there are left alone. dryRun only counts what's missing.",
  input: z.object({ dryRun: z.boolean().optional() }),
  output: ResultOut,
  async run(ctx, input) {
    if (!input.dryRun && ctx.startFaceRebuild) {
      const plan = await rebuildFaceCollection(ctx, { deadline: 0, dryRun: true });
      if (!plan.done) await ctx.startFaceRebuild();
      return { ...plan, started: !plan.done };
    }
    return { ...(await rebuildFaceCollection(ctx, { deadline: Date.now() + 20_000, dryRun: input.dryRun })), started: false };
  },
});

export const faceCollectionOps = [rebuildFaceCollectionOp] as const;
