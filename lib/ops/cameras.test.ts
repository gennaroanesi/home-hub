import { describe, expect, it } from "vitest";
import type { FaceSearch, OpContext } from "./context";
import { runOp } from "./registry";

/* eslint-disable @typescript-eslint/no-explicit-any */

function fakeCtx(seed: Record<string, any[]>, faces: { enrolled?: FaceSearch; visitors?: FaceSearch } = {}) {
  const tables: Record<string, Map<string, any>> = {};
  const table = (name: string) => (tables[name] ??= new Map());
  for (const [name, rows] of Object.entries(seed)) for (const r of rows) table(name).set(r.id, { ...r });
  let n = 0;
  const match = (row: any, filter: Record<string, any> = {}) => Object.entries(filter).every(([k, c]) => row[k] === c.eq);
  const models = new Proxy({} as Record<string, any>, {
    get: (_, name: string) => ({
      async list({ filter }: { filter?: any } = {}) {
        return { data: [...table(name).values()].filter((r) => match(r, filter)), nextToken: null };
      },
      async get({ id }: { id: string }) {
        return { data: table(name).get(id) ?? null };
      },
      async create(row: any) {
        const r = { id: `${name}-${++n}`, ...row };
        table(name).set(r.id, r);
        return { data: r };
      },
      async update(patch: any) {
        const next = { ...table(name).get(patch.id), ...patch };
        table(name).set(patch.id, next);
        return { data: next };
      },
      async delete({ id }: { id: string }) {
        table(name).delete(id);
        return { data: { id } };
      },
    }),
  });
  const log = { pushes: [] as any[], deletedFaces: [] as string[], deletedFiles: [] as string[], indexed: 0 };
  const ctx: OpContext = {
    client: { models },
    storage: {
      storeFromUrl: async () => "",
      copyUpload: async () => "",
      storeBytes: async (_img, prefix) => `${prefix}snap-${++n}.jpg`,
      copyStored: async (_k, prefix) => `${prefix}copy.jpg`,
      deleteObject: async (k) => void log.deletedFiles.push(k),
    },
    cameras: {
      snapshot: async () => ({ data: Buffer.from("jpg"), contentType: "image/jpeg" }),
      searchEnrolled: async () => faces.enrolled ?? { faceFound: true, matches: [] },
      searchVisitors: async () => faces.visitors ?? { faceFound: true, matches: [] },
      indexVisitor: async () => `face-${++log.indexed}`,
      deleteVisitorFaces: async (ids) => void log.deletedFaces.push(...ids),
      push: async (m) => void log.pushes.push(...m),
    },
    actor: { via: "api", personName: "Home Assistant" },
  };
  return { ctx, table, log };
}

const household = [
  { id: "p1", name: "Gennaro", groups: ["home-users"], cognitoUsername: "g" },
  { id: "p2", name: "Cristine", groups: ["home-users"], cognitoUsername: "c", mutedPushKinds: ["camera"] },
];
const seed = () => ({
  homePerson: household,
  homePushSubscription: [{ id: "s1", personId: "p1", expoPushToken: "tok1" }, { id: "s2", personId: "p2", expoPushToken: "tok2" }],
  homeDevice: [{ id: "d1", entityId: "camera.front_door_high", friendlyName: "Front Door High", area: "Porch" }],
  homeSettings: [{ id: "s", householdTimezone: "America/Chicago" }],
});

describe("record_camera_event", () => {
  it("saves a stranger as a new visitor and pushes to whoever hasn't muted cameras", async () => {
    const f = fakeCtx(seed());
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "ring" });
    expect(out.result.event).toMatchObject({ kind: "RING", cameraName: "Front Door", area: "Porch", who: "visitor", summary: "🔔 Someone new rang at Front Door", notified: true });
    expect(out.result.event.snapshotKey).toMatch(/^home\/cameras\/events\/\d{4}-\d{2}-\d{2}\//);
    expect([...f.table("homeCameraVisitor").values()]).toMatchObject([{ status: "UNKNOWN", faceIds: ["face-1"] }]);
    expect(f.log.pushes.map((p) => p.to)).toEqual(["tok1"]);
    expect(f.log.pushes[0].data.url).toBe(`/cameras?event=${out.result.event.id}`);
  });

  it("recognizes the household from their enrolled faces and doesn't announce them", async () => {
    const f = fakeCtx(
      { ...seed(), homePersonFace: [{ id: "pf", personId: "p2", rekognitionFaceId: "enrolled-2" }] },
      { enrolled: { faceFound: true, matches: [{ faceId: "photo-unnamed", similarity: 99 }, { faceId: "enrolled-2", similarity: 95 }] } },
    );
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person" });
    expect(out.result.event).toMatchObject({ who: "household", personName: "Cristine", notified: false });
    expect(f.table("homeCameraVisitor").size).toBe(0);
    expect(f.log.pushes).toEqual([]);
  });

  it("makes a visitor frequent on the third day and keeps a photo of them", async () => {
    const f = fakeCtx(
      { ...seed(), homeCameraVisitor: [{ id: "v1", status: "UNKNOWN", faceIds: ["fv"], sightingDays: ["2026-12-01", "2026-12-03"], lastSeenAt: "2026-12-03T15:00:00Z" }] },
      { visitors: { faceFound: true, matches: [{ faceId: "fv", similarity: 97 }] } },
    );
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "package", occurredAt: "2026-12-05T16:00:00Z" });
    expect(out.result.newFrequentVisitor).toBe(true);
    const v = f.table("homeCameraVisitor").get("v1");
    expect(v).toMatchObject({ status: "FREQUENT", lastEventId: out.result.event.id });
    expect(v.photoKey).toMatch(/^home\/cameras\/visitors\//);
  });

  it("keeps why there's no picture", async () => {
    const f = fakeCtx(seed());
    f.ctx.cameras!.snapshot = async () => {
      throw new Error("Home Assistant snapshot of camera.front_door_high: HTTP 404");
    };
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "ring" });
    expect(out.result.event).toMatchObject({ snapshotKey: null, who: "nobody", problem: "Snapshot: Home Assistant snapshot of camera.front_door_high: HTTP 404" });
  });

  it("doesn't announce a detection the picture doesn't back, and hides it from lists", async () => {
    const f = fakeCtx(seed(), { enrolled: { faceFound: false, matches: [] } });
    f.ctx.cameras!.detectLabels = async () => [{ name: "Plant", confidence: 96 }, { name: "Porch", confidence: 91 }];
    const out: any = await runOp(f.ctx, "record_camera_event", {
      camera: "camera.front_door_high",
      kind: "person",
      attributes: { event_id: "66f1", event_score: 71, entity_picture: "/api/camera_proxy/x?token=secret" },
    });
    expect(out.result.event).toMatchObject({
      confirmed: false,
      notified: false,
      labels: "Plant 96%, Porch 91%",
      summary: "👀 Nothing seen at Front Door (Unifi: person)",
      haAttributes: { event_id: "66f1", event_score: 71 },
    });
    expect(f.log.pushes).toEqual([]);
    const list: any = await runOp(f.ctx, "list_camera_events", {});
    expect(list.result).toMatchObject({ total: 0, unconfirmedCount: 1 });
    const all: any = await runOp(f.ctx, "list_camera_events", { unconfirmed: "show" });
    expect(all.result.total).toBe(1);
    // The next detection a moment later still counts (it may catch them).
    f.ctx.cameras!.detectLabels = async () => [{ name: "Person", confidence: 97 }];
    const next: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person" });
    expect(next.result).toMatchObject({ duplicate: false, event: { confirmed: true, notified: true } });
  });

  it("counts HA firing twice for one visit once", async () => {
    const f = fakeCtx(seed());
    const a: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person", occurredAt: "2026-12-06T15:00:00Z" });
    const b: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person", occurredAt: "2026-12-06T15:00:20Z" });
    expect(b.result).toMatchObject({ duplicate: true, event: { id: a.result.event.id } });
  });

  it("keeps the frame around the event that shows them best, not the late live one", async () => {
    const f = fakeCtx(seed());
    const stored: string[] = [];
    f.ctx.storage.storeBytes = async (img, prefix) => (stored.push(img.data.toString()), `${prefix}snap.jpg`);
    const at = Date.parse("2026-12-06T15:00:10Z");
    // A frame's picture is its offset from the event: the person is at the door 3 s before, gone after.
    f.ctx.cameras!.frameAt = async (_cam, t) => ({ data: Buffer.from(`f${Math.round((Date.parse(t) - at) / 1000)}`), contentType: "image/jpeg" });
    f.ctx.cameras!.snapshot = async () => ({ data: Buffer.from("live"), contentType: "image/jpeg" });
    const person = (area: number) => [{ name: "Person", confidence: 95, area }];
    const shows: Record<string, ReturnType<typeof person>> = { "f-4": person(0.05), "f-3": person(0.3), "f-2": person(0.2), f0: person(0.02) };
    f.ctx.cameras!.detectLabels = async (img) => shows[img.toString()] ?? [{ name: "Porch", confidence: 90 }];
    const searched: string[] = [];
    f.ctx.cameras!.searchEnrolled = async (img) => {
      searched.push(img.toString());
      return img.toString() === "f-3" ? { faceFound: true, matches: [], faceArea: 0.04 } : { faceFound: false, matches: [] };
    };
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person", occurredAt: "2026-12-06T15:00:10Z" });
    expect(stored).toEqual(["f-3"]);
    expect(searched.sort()).toEqual(["f-1", "f-2", "f-3", "f-4"]); // the first look, then the best 3
    expect(out.result.event).toMatchObject({ confirmed: true, who: "visitor", notified: true, problem: null });
  });

  it("looks no further when the frame at the moment Unifi saw it shows a face", async () => {
    const f = fakeCtx(seed());
    const asked: string[] = [];
    f.ctx.cameras!.frameAt = async (_cam, t) => (asked.push(t), { data: Buffer.from(t), contentType: "image/jpeg" });
    f.ctx.cameras!.detectLabels = async () => [{ name: "Person", confidence: 99, area: 0.2 }];
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person", occurredAt: "2026-12-06T15:00:10Z" });
    expect(asked).toEqual(["2026-12-06T15:00:09.000Z"]);
    expect(out.result.event).toMatchObject({ confirmed: true, who: "visitor" });
  });

  it("stores a small copy of the snapshot beside it, and deletes both with the event", async () => {
    const f = fakeCtx(seed());
    const put: { key: string; size: number }[] = [];
    f.ctx.storage.putBytes = async (img, key) => void put.push({ key, size: img.data.length });
    const widths: (number | undefined)[] = [];
    f.ctx.cameras!.frameAt = async (_cam, _t, o) => (widths.push(o?.width), { data: Buffer.alloc(o?.width ? 10 : 100), contentType: "image/jpeg" });
    f.ctx.cameras!.detectLabels = async () => [{ name: "Person", confidence: 99, area: 0.2 }];
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person", occurredAt: "2026-12-06T15:00:10Z" });
    const key = out.result.event.snapshotKey as string;
    expect(widths).toEqual([undefined, 480]);
    expect(put).toEqual([{ key: key.replace(/\.jpg$/, ".thumb.jpg"), size: 10 }]);
    await runOp(f.ctx, "delete_camera_event", { eventId: out.result.event.id });
    expect(f.log.deletedFiles).toEqual([key, key.replace(/\.jpg$/, ".thumb.jpg")]);
  });

  it("keeps no small copy when Protect didn't scale the frame", async () => {
    const f = fakeCtx(seed());
    const put: string[] = [];
    f.ctx.storage.putBytes = async (_img, key) => void put.push(key);
    f.ctx.cameras!.frameAt = async () => ({ data: Buffer.alloc(100), contentType: "image/jpeg" });
    f.ctx.cameras!.detectLabels = async () => [{ name: "Person", confidence: 99, area: 0.2 }];
    await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person", occurredAt: "2026-12-06T15:00:10Z" });
    expect(put).toEqual([]);
  });

  it("samples the frames around an event for tuning, without touching it", async () => {
    const f = fakeCtx(seed());
    const at = Date.parse("2026-12-06T15:00:10Z");
    f.ctx.cameras!.frameAt = async (_cam, t) => ({ data: Buffer.from(String((Date.parse(t) - at) / 1000)), contentType: "image/jpeg" });
    f.ctx.cameras!.detectLabels = async (img) => (Number(img.toString()) <= -2 && Number(img.toString()) >= -4 ? [{ name: "Person", confidence: 95, area: 0.1 }] : []);
    f.ctx.cameras!.searchEnrolled = async (img) => (img.toString() === "-3" ? { faceFound: true, matches: [], faceArea: 0.02 } : { faceFound: false, matches: [] });
    const out: any = await runOp(f.ctx, "sample_camera_frames", { camera: "camera.front_door_high", at: "2026-12-06T15:00:10Z", fromSec: -5, toSec: 1 });
    expect(out.result.frames.map((x: any) => x.offsetSec)).toEqual([-5, -4, -3, -2, -1, 0, 1]);
    expect(out.result.best).toEqual({ offsetSec: -3, firstFaceSec: -3, firstSeenSec: -4 });
    expect(f.table("homeCameraEvent").size).toBe(0);
  });

  it("finds people with PPE detection; a passer-by far away doesn't count", async () => {
    const f = fakeCtx(seed());
    const at = Date.parse("2026-12-06T15:00:10Z");
    const sec = (t: string) => Math.round((Date.parse(t) - at) / 1000);
    f.ctx.cameras!.frameAt = async (_cam, t) => ({ data: Buffer.from(`f${sec(t)}`), contentType: "image/jpeg" });
    f.ctx.cameras!.detectLabels = async () => [{ name: "Walking", confidence: 90 }];
    // Walking up with the box 8 s before the report, face showing 1 s before.
    f.ctx.cameras!.detectPeople = async (img) =>
      ({ "f-8": [{ confidence: 99.8, area: 0.008, face: false }], "f-1": [{ confidence: 99.9, area: 0.044, face: true }] })[img.toString()] ?? [];
    f.ctx.cameras!.searchEnrolled = async (img) => (img.toString() === "f-1" ? { faceFound: true, matches: [], faceArea: 0.01 } : { faceFound: false, matches: [] });
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person", occurredAt: "2026-12-06T15:00:10Z" });
    expect(out.result.event).toMatchObject({ confirmed: true, labels: "Person 100%", who: "visitor" });

    const g = fakeCtx(seed(), { enrolled: { faceFound: false, matches: [] } });
    g.ctx.cameras!.frameAt = async (_cam, t) => ({ data: Buffer.from(t), contentType: "image/jpeg" });
    g.ctx.cameras!.detectPeople = async () => [{ confidence: 100, area: 0.002, face: false }];
    const far: any = await runOp(g.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "person", occurredAt: "2026-12-06T15:00:10Z" });
    expect(far.result.event).toMatchObject({ confirmed: false, labels: "Person far away 100%", notified: false });
  });

  it("uses the live picture when the recording can't be read, and says so", async () => {
    const f = fakeCtx(seed());
    f.ctx.cameras!.frameAt = async () => {
      throw new Error("Protect frame: HTTP 404");
    };
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "ring", occurredAt: "2026-12-06T15:00:10Z" });
    expect(out.result.event).toMatchObject({ who: "visitor", problem: "Recording: Protect frame: HTTP 404 (used the live picture)" });
    expect(out.result.event.snapshotKey).toBeTruthy();
  });

  it("stops at the first frame that shows a vehicle", async () => {
    const f = fakeCtx(seed());
    f.ctx.cameras!.frameAt = async (_cam, t) => ({ data: Buffer.from(t), contentType: "image/jpeg" });
    let calls = 0;
    f.ctx.cameras!.detectLabels = async () => (++calls === 2 ? [{ name: "Car", confidence: 90 }] : []);
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "vehicle", occurredAt: "2026-12-06T15:00:10Z" });
    expect(calls).toBe(2);
    expect(out.result.event).toMatchObject({ confirmed: true, labels: "Car 90%" });
  });

  it("answers Home Assistant right away and looks at the frames in the background", async () => {
    const f = fakeCtx(seed());
    const started: string[] = [];
    f.ctx.startCameraAnalysis = async (id) => void started.push(id);
    const out: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "ring", occurredAt: "2026-12-06T15:00:10Z" });
    expect(started).toEqual([out.result.event.id]);
    expect(out.result.event).toMatchObject({ snapshotKey: null, notified: false, who: "nobody" });
    // HA firing again meanwhile is the same visit.
    const again: any = await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "ring", occurredAt: "2026-12-06T15:00:20Z" });
    expect(again.result).toMatchObject({ duplicate: true });
    const { analyzeCameraEvent } = await import("./cameras");
    const done = await analyzeCameraEvent(f.ctx, out.result.event.id);
    expect(done.event).toMatchObject({ who: "visitor", notified: true });
    expect(f.log.pushes).toHaveLength(1);
  });

  it("looks at an old event again without notifying, replacing its snapshot; no recording, no change", async () => {
    const f = fakeCtx(seed());
    const old = { id: "e1", camera: "camera.front_door_high", cameraName: "Front door", kind: "PERSON", occurredAt: "2026-12-06T15:00:10Z", month: "2026-12", snapshotKey: "home/cameras/events/2026-12-06/old.jpg", confirmed: false, notified: false, summary: "👀 Nothing seen at Front door (Unifi: person)" };
    f.table("homeCameraEvent").set("e1", { ...old });
    f.ctx.cameras!.frameAt = async (_cam, t) => ({ data: Buffer.from(t), contentType: "image/jpeg" });
    f.ctx.cameras!.detectPeople = async () => [{ confidence: 99, area: 0.05, face: true }];
    const out: any = await runOp(f.ctx, "reanalyze_camera_event", { eventId: "e1" });
    expect(out.result).toMatchObject({ replaced: true, before: { confirmed: false }, event: { confirmed: true, who: "visitor", notified: false } });
    expect(out.result.event.snapshotKey).not.toBe(old.snapshotKey);
    expect(f.log.deletedFiles).toEqual([old.snapshotKey, old.snapshotKey.replace(/\.jpg$/, ".thumb.jpg")]);
    expect(f.log.pushes).toEqual([]);

    f.table("homeCameraEvent").set("e2", { ...old, id: "e2" });
    f.ctx.cameras!.frameAt = async () => {
      throw new Error("HTTP 404");
    };
    const gone: any = await runOp(f.ctx, "reanalyze_camera_event", { eventId: "e2" });
    expect(gone.result).toMatchObject({ replaced: false, event: { snapshotKey: old.snapshotKey, confirmed: false } });
  });

  it("deletes saved sample frames, and nothing outside their folder", async () => {
    const f = fakeCtx(seed());
    const out: any = await runOp(f.ctx, "delete_camera_samples", { keys: ["home/cameras/samples/2026-12-07/a.jpg", "home/cameras/events/2026-12-07/b.jpg", "home/cameras/samples/../x.jpg"] });
    expect(out.result).toEqual({ deleted: 1, refused: ["home/cameras/events/2026-12-07/b.jpg", "home/cameras/samples/../x.jpg"] });
    expect(f.log.deletedFiles).toEqual(["home/cameras/samples/2026-12-07/a.jpg"]);
  });

  it("purges old events and forgotten visitors", async () => {
    const old = new Date(Date.now() - 100 * 86_400_000).toISOString();
    const f = fakeCtx({
      ...seed(),
      homeCameraEvent: [{ id: "e-old", camera: "camera.front_door_high", kind: "PERSON", occurredAt: old, month: old.slice(0, 7), snapshotKey: "home/cameras/events/x/old.jpg" }],
      homeCameraVisitor: [{ id: "v-old", status: "UNKNOWN", faceIds: ["f-old"], lastSeenAt: old }, { id: "v-ups", status: "NAMED", name: "UPS", faceIds: ["f-ups"], lastSeenAt: old }],
    });
    await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "vehicle" });
    expect(f.table("homeCameraEvent").has("e-old")).toBe(false);
    expect(f.log.deletedFiles).toContain("home/cameras/events/x/old.jpg");
    expect([...f.table("homeCameraVisitor").keys()]).toEqual(["v-ups"]);
    expect(f.log.deletedFaces).toEqual(["f-old"]);
  });
});

describe("visitors", () => {
  it("are named after a business and get a photo of their own; forgetting deletes their faces", async () => {
    const f = fakeCtx({
      ...seed(),
      homeBusiness: [{ id: "b1", name: "UPS" }],
      homeCameraEvent: [{ id: "e1", camera: "camera.front_door_high", kind: "PACKAGE", occurredAt: "2026-12-05T16:00:00Z", visitorId: "v1", snapshotKey: "home/cameras/events/d/e1.jpg" }],
      homeCameraVisitor: [{ id: "v1", status: "FREQUENT", faceIds: ["fa", "fb"], lastEventId: "e1", sightingDays: ["2026-12-01", "2026-12-03", "2026-12-05"] }],
    });
    const named: any = await runOp(f.ctx, "update_camera_visitor", { visitorId: "v1", businessId: "b1" });
    expect(named.result.visitor).toEqual({ id: "v1", status: "NAMED", name: "UPS" });
    expect(f.table("homeCameraVisitor").get("v1").photoKey).toBe("home/cameras/visitors/copy.jpg");

    const list: any = await runOp(f.ctx, "list_camera_events", { from: "2026-12-01", to: "2026-12-06" });
    expect(list.result.events[0]).toMatchObject({ visitorName: "UPS", summary: "📦 Package at Front door · UPS" });

    await runOp(f.ctx, "delete_camera_visitor", { visitorId: "v1" });
    expect(f.log.deletedFaces).toEqual(["fa", "fb"]);
    expect(f.log.deletedFiles).toEqual(["home/cameras/visitors/copy.jpg"]);
    expect(f.table("homeCameraEvent").get("e1").visitorId).toBeNull();
  });

  it("keep another angle of an unknown visitor's face too", async () => {
    const f = fakeCtx(
      { ...seed(), homeCameraVisitor: [{ id: "v1", status: "UNKNOWN", faceIds: ["fv"], sightingDays: ["2026-12-04"], lastSeenAt: "2026-12-04T15:00:00Z" }] },
      { visitors: { faceFound: true, matches: [{ faceId: "fv", similarity: 87 }] } },
    );
    await runOp(f.ctx, "record_camera_event", { camera: "camera.front_door_high", kind: "ring", occurredAt: "2026-12-05T16:00:00Z" });
    expect(f.table("homeCameraVisitor").get("v1").faceIds).toEqual(["fv", "face-1"]);
  });

  it("two visitors who are the same person are merged: faces, days, events and the name", async () => {
    const f = fakeCtx({
      ...seed(),
      homeCameraEvent: [
        { id: "e1", camera: "camera.front_door_high", kind: "RING", occurredAt: "2026-12-05T16:00:00Z", visitorId: "v1", summary: "🔔 Someone new rang at Front door" },
        { id: "e2", camera: "camera.front_door_high", kind: "RING", occurredAt: "2026-12-07T16:00:00Z", visitorId: "v2" },
      ],
      homeCameraVisitor: [
        { id: "v1", status: "UNKNOWN", faceIds: ["fa"], sightingDays: ["2026-12-05"], firstSeenAt: "2026-12-05T16:00:00Z", lastSeenAt: "2026-12-05T16:00:00Z", lastEventId: "e1", photoKey: "home/cameras/visitors/v1.jpg" },
        { id: "v2", status: "NAMED", name: "Mail carrier", faceIds: ["fb", "fc"], sightingDays: ["2026-12-07"], firstSeenAt: "2026-12-07T16:00:00Z", lastSeenAt: "2026-12-07T16:00:00Z", lastEventId: "e2", photoKey: "home/cameras/visitors/v2.jpg" },
      ],
    });
    const out: any = await runOp(f.ctx, "merge_camera_visitors", { visitorId: "v1", intoVisitorId: "v2" });
    expect(out.result).toEqual({ visitor: { id: "v2", status: "NAMED", name: "Mail carrier" }, events: 1 });
    expect(f.table("homeCameraVisitor").has("v1")).toBe(false);
    expect(f.table("homeCameraVisitor").get("v2")).toMatchObject({ faceIds: ["fb", "fc", "fa"], sightingDays: ["2026-12-05", "2026-12-07"], firstSeenAt: "2026-12-05T16:00:00Z", lastEventId: "e2", photoKey: "home/cameras/visitors/v2.jpg" });
    expect(f.table("homeCameraEvent").get("e1")).toMatchObject({ visitorId: "v2", summary: "🔔 Mail carrier rang at Front door" });
    expect(f.log.deletedFaces).toEqual([]);
    expect(f.log.deletedFiles).toEqual(["home/cameras/visitors/v1.jpg"]);
  });

  it("a visitor who is someone from the household is enrolled as their face and their events become theirs", async () => {
    const f = fakeCtx({
      ...seed(),
      homeCameraEvent: [
        { id: "e1", camera: "camera.front_door_high", kind: "PERSON", occurredAt: "2026-12-05T16:00:00Z", visitorId: "v1", snapshotKey: "home/cameras/events/a.jpg", faceCount: 2 },
        { id: "e2", camera: "camera.front_door_high", kind: "RING", occurredAt: "2026-12-07T16:00:00Z", visitorId: "v1", snapshotKey: "home/cameras/events/b.jpg", faceCount: 1 },
      ],
      homeCameraVisitor: [{ id: "v1", status: "NAMED", name: "Cris", faceIds: ["fa", "fb"], photoKey: "home/cameras/visitors/v1.jpg" }],
    });
    const indexed: string[] = [];
    f.ctx.cameras!.indexEnrolled = async (key) => {
      indexed.push(key);
      return key.endsWith("v1.jpg") ? [] : [{ faceId: `enr-${indexed.length}`, confidence: 99, box: { Width: 0.1, Height: 0.1, Left: 0, Top: 0 } }];
    };
    const out: any = await runOp(f.ctx, "camera_visitor_is_person", { visitorId: "v1", personId: "p2" });
    expect(out.result).toEqual({ person: { id: "p2", name: "Cristine" }, facesEnrolled: 2, events: 2 });
    expect(indexed).toEqual(["home/cameras/events/b.jpg", "home/cameras/events/a.jpg", "home/cameras/visitors/v1.jpg"]);
    expect([...f.table("homePersonFace").values()].map((r) => [r.personId, r.rekognitionFaceId])).toEqual([["p2", "enr-1"], ["p2", "enr-2"]]);
    expect(f.table("homeCameraEvent").get("e2")).toMatchObject({ personId: "p2", visitorId: null, summary: "🔔 Cristine rang at Front door" });
    expect(f.table("homeCameraVisitor").size).toBe(0);
    expect(f.log.deletedFaces).toEqual(["fa", "fb"]);
  });
});
