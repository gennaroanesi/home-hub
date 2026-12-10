import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { runOp } from "./registry";

function table(initial: any[]) {
  const rows = initial.map((r) => ({ ...r }));
  let n = 0;
  return {
    rows,
    model: {
      list: async () => ({ data: rows, nextToken: null }),
      get: async ({ id }: any) => ({ data: rows.find((r) => r.id === id) ?? null }),
      create: async (row: any) => {
        const saved = { id: `new-${++n}`, ...row };
        rows.push(saved);
        return { data: saved };
      },
      update: async ({ id, ...patch }: any) => {
        const row = rows.find((r) => r.id === id);
        if (!row) return { data: null };
        Object.assign(row, patch);
        return { data: row };
      },
      delete: async ({ id }: any) => {
        const i = rows.findIndex((r) => r.id === id);
        if (i < 0) return { data: null };
        rows.splice(i, 1);
        return { data: { id } };
      },
    },
  };
}

const gennaro = { id: "g", name: "Gennaro Anesi", cognitoUsername: "gen", groups: ["home-users"] };
const cris = { id: "c", name: "Cristine", cognitoUsername: "cris", groups: ["home-users"] };
const work = { id: "work", name: "Work", kind: "WORK", latitude: 30.2872, longitude: -97.7431, radiusMeters: 200 };

function setup(actor: OpContext["actor"]) {
  const t = {
    homePerson: table([gennaro, cris]),
    homePlace: table([work]),
    homePersonLocation: table([]),
    homeLocationEvent: table([]),
    homeLocationPoint: table([]),
    homeSettings: table([{ id: "main", timezone: "America/Chicago" }]),
  };
  const ctx: OpContext = {
    client: { models: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.model])) },
    storage: { storeFromUrl: async () => "", copyUpload: async () => "" },
    actor,
  };
  return { ctx, t };
}

describe("location ops", () => {
  it("records the caller's own report and answers where_is", async () => {
    const { ctx, t } = setup({ via: "mobile", username: "gen" });
    // An hour ago: where_is lists only recent visits, so a fixed date goes stale.
    const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const r: any = await runOp(ctx, "report_location", { crossings: [{ placeId: "work", kind: "ENTER", at }] });
    expect(r.result).toMatchObject({ sharing: true, placeName: "Work" });
    expect(t.homePersonLocation.rows[0]).toMatchObject({ id: "g", personId: "g", placeId: "work" });
    expect(t.homeLocationEvent.rows[0]).toMatchObject({ personId: "g", kind: "ENTER", placeName: "Work" });
    expect(t.homeLocationEvent.rows[0].expiresAt).toBeGreaterThan(Date.parse(at) / 1000);

    const asked: any = await runOp({ ...ctx, actor: { via: "whatsapp", personName: "Cristine" } }, "where_is", { personName: "Gennaro" });
    expect(asked.result.people[0]).toMatchObject({ name: "Gennaro Anesi", sharing: "ON", placeName: "Work" });
    expect(asked.result.people[0].text).toMatch(/^At Work since/);
    expect(asked.result.people[0].visits).toHaveLength(1);

    const all: any = await runOp(ctx, "where_is", {});
    expect(all.result.people.find((p: any) => p.name === "Cristine")).toMatchObject({ sharing: "NEVER" });
  });

  it("is never answered in a group chat", async () => {
    const { ctx } = setup({ via: "whatsapp", personName: "Cristine", groupChat: true });
    const out: any = await runOp(ctx, "where_is", {});
    expect(out.error).toMatch(/private/);
  });

  it("only the app reports, for the signed-in person", async () => {
    const { ctx } = setup({ via: "whatsapp", personName: "Gennaro" });
    const out: any = await runOp(ctx, "report_location", { position: { latitude: 30, longitude: -97, at: "2026-12-08T15:00:00Z" } });
    expect(out.error).toMatch(/Only the Home Hub app/);
  });

  it("pausing forgets where you are and ignores reports", async () => {
    const { ctx, t } = setup({ via: "mobile", username: "gen" });
    await runOp(ctx, "report_location", { position: { latitude: 30.2872, longitude: -97.7431, accuracy: 10, at: "2026-12-08T15:00:00Z" } });
    expect(t.homePersonLocation.rows[0]).toMatchObject({ placeId: "work", latitude: 30.2872 });
    await runOp(ctx, "set_location_sharing", { sharing: false });
    expect(t.homePersonLocation.rows[0]).toMatchObject({ sharing: "PAUSED", placeId: null, latitude: null });
    const r: any = await runOp(ctx, "report_location", { position: { latitude: 30.2872, longitude: -97.7431, at: "2026-12-08T15:10:00Z" } });
    expect(r.result.sharing).toBe(false);
    expect(t.homePersonLocation.rows[0].latitude).toBeNull();
    const w: any = await runOp(ctx, "where_is", { personName: "Gennaro" });
    expect(w.result.people[0]).toMatchObject({ sharing: "PAUSED", text: "Not sharing location", position: null });
  });

  it("saves and deletes places; deleting moves anyone there to away", async () => {
    const { ctx, t } = setup({ via: "mobile", username: "gen" });
    const saved: any = await runOp(ctx, "save_place", { name: " Target ", kind: "STORE", latitude: 30.3, longitude: -97.7 });
    expect(saved.result.place).toMatchObject({ name: "Target", radiusMeters: 150 });
    await runOp(ctx, "report_location", { crossings: [{ placeId: "work", kind: "ENTER", at: "2026-12-08T15:00:00Z" }] });
    await runOp(ctx, "delete_place", { id: "work" });
    expect(t.homePersonLocation.rows[0]).toMatchObject({ placeId: null, lastPlaceName: "Work" });
  });

  it("keeps a trail only when the person opts in, and deletes it when they stop", async () => {
    const { ctx, t } = setup({ via: "mobile", username: "gen" });
    const trail = [
      { latitude: 30.2672, longitude: -97.7431, accuracy: 10, at: "2026-12-08T15:00:00Z" },
      { latitude: 30.2772, longitude: -97.7431, accuracy: 10, at: "2026-12-08T15:05:00Z" },
      { latitude: 30.2872, longitude: -97.7431, accuracy: 10, at: "2026-12-08T15:10:00Z" },
    ];
    const off: any = await runOp(ctx, "report_location", { trail, position: trail[2] });
    expect(off.result.trailDays).toBe(0);
    expect(t.homeLocationPoint.rows).toHaveLength(0);

    await runOp(ctx, "set_location_trail", { days: 30 });
    const on: any = await runOp(ctx, "report_location", { trail, position: trail[2] });
    expect(on.result.trailDays).toBe(30);
    expect(t.homeLocationPoint.rows).toHaveLength(3);
    expect(t.homeLocationPoint.rows[0].expiresAt).toBe(Date.parse("2026-12-08T15:00:00Z") / 1000 + 30 * 86400);
    // Resending the same points adds nothing.
    await runOp(ctx, "report_location", { trail, position: trail[2] });
    expect(t.homeLocationPoint.rows).toHaveLength(3);

    const day: any = await runOp({ ...ctx, actor: { via: "web", username: "cris" } }, "get_location_trail", { personName: "Gennaro", day: "2026-12-08", at: "2026-12-08T15:06:00Z" });
    expect(day.result.points).toHaveLength(3);
    expect(day.result.km).toBeCloseTo(2.2, 1);
    expect(day.result.near.text).toMatch(/^At Work|^Away/);

    const stop: any = await runOp(ctx, "set_location_trail", { days: 0 });
    expect(stop.result.deleted).toBe(3);
    expect(t.homeLocationPoint.rows).toHaveLength(0);
  });
});
