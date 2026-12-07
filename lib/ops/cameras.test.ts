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
});
