import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { boxOverlap, matchBoxes, planFaceRebuild, rebuildFaceCollection } from "./face-collection";

/* eslint-disable @typescript-eslint/no-explicit-any */

const box = (Left: number, Top: number, size = 0.1) => ({ Left, Top, Width: size, Height: size });

describe("matching re-indexed faces to the old ones", () => {
  it("measures box overlap", () => {
    expect(boxOverlap(box(0, 0), box(0, 0))).toBe(1);
    expect(boxOverlap(box(0, 0), box(0.5, 0.5))).toBe(0);
    expect(boxOverlap(box(0, 0), box(0.05, 0))).toBeCloseTo(1 / 3);
  });
  it("gives each old face the new one covering it, each new face once", () => {
    const map = matchBoxes(
      [{ oldId: "o1", box: box(0.1, 0.1) }, { oldId: "o2", box: box(0.6, 0.6) }, { oldId: "o3", box: box(0.9, 0) }],
      [{ faceId: "n2", box: box(0.61, 0.6) }, { faceId: "n1", box: box(0.11, 0.1) }],
    );
    expect(map.get("o1")).toBe("n1");
    expect(map.get("o2")).toBe("n2");
    expect(map.has("o3")).toBe(false);
  });
});

const seed = () => ({
  personFaces: [
    { id: "pf1", personId: "p1", rekognitionFaceId: "old-e1", enrolledFromPhotoId: "ph1" },
    { id: "pf2", personId: "p2", rekognitionFaceId: "kept", enrolledFromPhotoId: "ph1" },
    { id: "pf3", personId: "p2", rekognitionFaceId: "old-lost" },
  ],
  photoFaces: [
    { id: "r1", photoId: "ph1", personId: "p1", rekognitionFaceId: "old-e1", boundingBox: JSON.stringify(box(0.1, 0.1)) },
    { id: "r2", photoId: "ph2", personId: "p1", rekognitionFaceId: "old-e1", boundingBox: JSON.stringify(box(0.3, 0.3)) },
    { id: "r3", photoId: "ph2", rekognitionFaceId: "old-c1", boundingBox: JSON.stringify(box(0.7, 0.7)) },
    { id: "r4", photoId: "ph3", rekognitionFaceId: "kept-c", boundingBox: JSON.stringify(box(0.7, 0.7)) },
  ],
});

describe("planFaceRebuild", () => {
  it("indexes the enrolled faces' photos first, then photos with unnamed faces that are gone", () => {
    const { personFaces, photoFaces } = seed();
    const plan = planFaceRebuild(personFaces, photoFaces, new Set(["kept", "kept-c"]));
    expect(plan.enrolled).toEqual([{ photoId: "ph1", wanted: [{ oldId: "old-e1", box: box(0.1, 0.1) }] }]);
    expect(plan.candidates).toEqual([{ photoId: "ph2", wanted: [{ oldId: "old-c1", box: box(0.7, 0.7) }] }]);
    expect(plan.lost.map((f) => f.id)).toEqual(["pf3"]);
  });
});

describe("rebuildFaceCollection", () => {
  it("re-indexes, points every row at the new FaceIds and drops faces nobody had", async () => {
    const { personFaces, photoFaces } = seed();
    const tables: Record<string, Map<string, any>> = {
      homePersonFace: new Map(personFaces.map((r) => [r.id, { ...r }])),
      homePhotoFace: new Map(photoFaces.map((r) => [r.id, { ...r }])),
      homePhoto: new Map([
        ["ph1", { id: "ph1", s3key: "home/photos/1.jpg", contentType: "image/jpeg" }],
        ["ph2", { id: "ph2", s3key: "home/photos/2.jpg", contentType: "image/jpeg" }],
      ]),
    };
    const model = (name: string) => ({
      list: async () => ({ data: [...tables[name].values()], nextToken: null }),
      get: async ({ id }: { id: string }) => ({ data: tables[name].get(id) ?? null }),
      update: async (patch: any) => {
        tables[name].set(patch.id, { ...tables[name].get(patch.id), ...patch });
        return { data: tables[name].get(patch.id) };
      },
    });
    const deleted: string[] = [];
    const found: Record<string, { faceId: string; confidence: number; box: any }[]> = {
      "home/photos/1.jpg": [{ faceId: "new-e1", confidence: 99, box: box(0.1, 0.1) }, { faceId: "new-x", confidence: 99, box: box(0.5, 0.1) }],
      "home/photos/2.jpg": [{ faceId: "new-p2", confidence: 99, box: box(0.3, 0.3) }, { faceId: "new-c1", confidence: 99, box: box(0.7, 0.7) }],
    };
    const ctx = {
      client: { models: new Proxy({}, { get: (_, n: string) => model(n) }) },
      storage: {} as any,
      cameras: {
        deleteVisitorFaces: async () => undefined,
        enrolledFaceIds: async () => new Set(["kept", "kept-c"]),
        indexEnrolled: async (key: string) => found[key] ?? [],
        deleteEnrolledFaces: async (ids: string[]) => void deleted.push(...ids),
      },
      actor: { via: "api" },
    } as unknown as OpContext;
    const out = await rebuildFaceCollection(ctx, { deadline: Date.now() + 10_000 });
    expect(out).toMatchObject({ done: true, enrolledRebuilt: 1, enrolledLost: 1, photosIndexed: 2, photosLeft: 0, facesRestored: 2 });
    expect(tables.homePersonFace.get("pf1").rekognitionFaceId).toBe("new-e1");
    expect(tables.homePhotoFace.get("r1").rekognitionFaceId).toBe("new-e1");
    expect(tables.homePhotoFace.get("r2").rekognitionFaceId).toBe("new-e1");
    expect(tables.homePhotoFace.get("r3").rekognitionFaceId).toBe("new-c1");
    expect(tables.homePhotoFace.get("r4").rekognitionFaceId).toBe("kept-c");
    expect(deleted.sort()).toEqual(["new-p2", "new-x"]);
  });
});
