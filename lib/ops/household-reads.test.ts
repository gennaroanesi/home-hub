import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { runOp } from "./registry";

/* eslint-disable @typescript-eslint/no-explicit-any */

// In-memory tables that page like DynamoDB: a filtered list reads PAGE rows of
// the table and returns the matches among them, with a nextToken while rows
// remain. A read that takes only the first page misses rows past it.
const PAGE = 3;
function fakeCtx(seed: Record<string, any[]>) {
  const tables: Record<string, Map<string, any>> = {};
  const table = (name: string) => (tables[name] ??= new Map());
  for (const [name, rows] of Object.entries(seed)) for (const r of rows) table(name).set(r.id, { ...r });
  let n = 0;
  const cond = (v: any, c: any) =>
    "eq" in c ? v === c.eq : "ge" in c ? v >= c.ge : "between" in c ? v >= c.between[0] && v <= c.between[1] : (v ?? []).includes(c.contains);
  const match = (row: any, filter: Record<string, any> = {}) => Object.entries(filter).every(([k, c]) => cond(row[k], c));
  const models = new Proxy({} as Record<string, any>, {
    get: (_, name: string) => ({
      async list({ filter, nextToken }: { filter?: any; nextToken?: string | null } = {}) {
        const all = [...table(name).values()];
        const start = nextToken ? Number(nextToken) : 0;
        const page = all.slice(start, start + PAGE);
        return { data: page.filter((r) => match(r, filter)), nextToken: start + PAGE < all.length ? String(start + PAGE) : null };
      },
      async get({ id }: { id: string }) {
        return { data: table(name).get(id) ?? null };
      },
      async create(row: any) {
        const saved = { id: `${name}-${++n}`, ...row };
        table(name).set(saved.id, saved);
        return { data: saved };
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
  const ctx: OpContext = {
    client: { models },
    storage: { storeFromUrl: async () => "", copyUpload: async () => "" },
    actor: { via: "api", personName: "Gennaro" },
  };
  return { ctx, rows: (name: string) => [...table(name).values()] };
}

const people = [
  { id: "g", name: "Gennaro", groups: ["home-users"], features: ["WORK", "FINANCE", "BOTH"] },
  { id: "c", name: "Cristine", groups: ["home-users"], features: ["WORK", "FINANCE", "BOTH"] },
];
const settings = [{ id: "s", householdTimezone: "America/Chicago" }];

describe("list_tasks", () => {
  it("reads every page, soonest first, with names; a person sees theirs and the household's", async () => {
    const tasks = Array.from({ length: 8 }, (_, i) => ({
      id: `t${i}`,
      title: `Task ${i}`,
      isCompleted: i % 2 === 1,
      dueDate: i === 6 ? null : `2026-0${9 - i}-01`,
      assignedPersonIds: i === 2 ? ["c"] : i === 4 ? ["g"] : [],
    }));
    const f = fakeCtx({ homeTask: tasks, homePerson: people, homeSettings: settings });
    const all: any = await runOp(f.ctx, "list_tasks", {});
    expect(all.result.tasks.map((t: any) => t.id)).toEqual(["t4", "t2", "t0", "t6"]);
    expect(all.result.tasks[0]).toMatchObject({ assignedPeople: ["Gennaro"], overdue: true });
    const mine: any = await runOp(f.ctx, "list_tasks", { person: "Gennaro" });
    expect(mine.result.tasks.map((t: any) => t.id)).toEqual(["t4", "t0", "t6"]);
    expect(((await runOp(f.ctx, "list_tasks", { person: "Nobody" })) as any).error).toMatch(/No one called/);
  });
});

describe("list_calendar_days", () => {
  it("takes every page of the range, with the person's name and the place as an object", async () => {
    const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"].flatMap((date, i) => [
      { id: `g${i}`, date, personId: "g", status: "WORKING_OFFICE", location: i === 4 ? JSON.stringify({ city: "Austin" }) : null },
      { id: `c${i}`, date, personId: "c", status: "WORKING_HOME" },
    ]);
    const f = fakeCtx({ homeCalendarDay: days, homePerson: people, homeSettings: settings });
    const out: any = await runOp(f.ctx, "list_calendar_days", { fromDate: "2026-12-02", toDate: "2026-12-05", person: "Gennaro" });
    expect(out.result.days.map((d: any) => d.date)).toEqual(["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
    expect(out.result.days[3]).toMatchObject({ person: "Gennaro", location: { city: "Austin", country: null } });
  });
});

describe("trips", () => {
  const seed = () => ({
    homePerson: people,
    homeSettings: settings,
    homeTrip: [
      { id: "old", name: "Past", startDate: "2020-01-01", endDate: "2020-01-05", participantIds: [] },
      { id: "t1", name: "Miami", startDate: "2099-03-01", endDate: "2099-03-05", participantIds: ["g"], destination: { city: "Miami" } },
    ],
    homeTripLeg: [
      { id: "l2", tripId: "t1", mode: "COMMERCIAL_FLIGHT", departAt: "2099-03-05T10:00:00.000Z", sortOrder: 1 },
      { id: "x", tripId: "old", mode: "CAR", sortOrder: 0 },
      { id: "l1", tripId: "t1", mode: "COMMERCIAL_FLIGHT", departAt: "2099-03-01T08:00:00.000Z", sortOrder: 0 },
    ],
    homeTripReservation: [{ id: "r1", tripId: "t1", type: "HOTEL", name: "Hotel", startAt: "2099-03-01T15:00:00.000Z" }],
  });

  it("list_trips: upcoming ones with legs and reservations inline, people by name", async () => {
    const f = fakeCtx(seed());
    const out: any = await runOp(f.ctx, "list_trips", {});
    expect(out.result.trips.map((t: any) => t.id)).toEqual(["t1"]);
    const [t] = out.result.trips;
    expect(t.legs.map((l: any) => l.id)).toEqual(["l1", "l2"]);
    expect(t.reservations.map((r: any) => r.name)).toEqual(["Hotel"]);
    expect(t).toMatchObject({ participants: ["Gennaro"], destination: { city: "Miami" } });
    expect(((await runOp(f.ctx, "list_trips", { includePast: true })) as any).result.trips).toHaveLength(2);
  });

  it("create_trip / update_trip: dates in order, names resolved, the destination merged", async () => {
    const f = fakeCtx(seed());
    expect(((await runOp(f.ctx, "create_trip", { name: "X", startDate: "2099-05-03", endDate: "2099-05-01" })) as any).error).toMatch(/ends before/);
    expect(((await runOp(f.ctx, "create_trip", { name: "X", startDate: "2099-05-01", endDate: "2099-05-03", participants: ["Zed"] })) as any).error).toMatch(/No one called/);
    const made: any = await runOp(f.ctx, "create_trip", {
      name: " Lisbon ",
      startDate: "2099-05-01",
      endDate: "2099-05-03",
      participants: ["both"],
      destination: { city: "Lisbon", country: "Portugal", latitude: 38.7 },
    });
    expect(made.result.trip).toMatchObject({ name: "Lisbon", participants: ["Gennaro", "Cristine"], destination: { city: "Lisbon", country: "Portugal" } });
    const id = made.result.trip.id;
    const up: any = await runOp(f.ctx, "update_trip", { tripId: id, destination: { city: "Porto" }, notes: "" });
    expect(up.result.trip.destination).toMatchObject({ city: "Porto", country: "Portugal", latitude: 38.7 });
    expect(((await runOp(f.ctx, "update_trip", { tripId: id, endDate: "2099-04-01" })) as any).error).toMatch(/ends before/);
  });
});

describe("shopping reads", () => {
  it("counts and lists every open item across pages, in the lists' order", async () => {
    const f = fakeCtx({
      homeShoppingList: [
        { id: "a", name: "Supermarket", sortOrder: 0 },
        { id: "b", name: "Home Depot", sortOrder: 1 },
        { id: "z", name: "Old", sortOrder: 2, isArchived: true },
      ],
      homeShoppingItem: [
        { id: "i1", listId: "b", name: "Screws", isChecked: false, sortOrder: 0 },
        { id: "i2", listId: "a", name: "Milk", isChecked: true, sortOrder: 0 },
        { id: "i3", listId: "a", name: "Eggs", isChecked: false, sortOrder: 2, quantity: 12 },
        { id: "i4", listId: "a", name: "Bread", isChecked: false, sortOrder: 1 },
        { id: "i5", listId: "z", name: "Gone", isChecked: false, sortOrder: 0 },
      ],
    });
    const lists: any = await runOp(f.ctx, "list_shopping_lists", {});
    expect(lists.result.lists.map((l: any) => [l.name, l.uncheckedCount])).toEqual([["Supermarket", 2], ["Home Depot", 1]]);
    const all: any = await runOp(f.ctx, "list_shopping_items", {});
    expect(all.result.items.map((i: any) => i.name)).toEqual(["Bread", "Eggs", "Screws"]);
    const one: any = await runOp(f.ctx, "list_shopping_items", { listName: "supermarket" });
    expect(one.result).toMatchObject({ listName: "Supermarket", items: [{ name: "Bread" }, { name: "Eggs", quantity: "12" }] });
  });
});

describe("document reads", () => {
  it("never return a number, count days to expiry, and show the trips a document is on", async () => {
    const f = fakeCtx({
      homePerson: people,
      homeSettings: settings,
      homeTrip: [{ id: "t1", name: "Miami", startDate: "2099-01-01", endDate: "2099-01-02", documentIds: ["d2"] }],
      homeDocument: [
        { id: "d1", title: "Deed", type: "PROPERTY", scope: "HOUSEHOLD" },
        { id: "d2", title: "Passport", type: "TRAVEL", ownerPersonId: "g", documentNumber: "X123", expiresDate: "2000-01-01", s3Key: "home/documents/p.pdf" },
        { id: "d3", title: "Licence", type: "ID", ownerPersonId: "c", expiresDate: "2999-01-01" },
        { id: "d4", title: "Insurance", type: "INSURANCE", ownerPersonId: "g" },
      ],
    });
    const mine: any = await runOp(f.ctx, "list_documents", { ownerName: "gennaro" });
    expect(mine.result.documents.map((d: any) => d.title)).toEqual(["Insurance", "Passport"]);
    expect(JSON.stringify(mine.result)).not.toContain("X123");
    expect(mine.result.documents[1]).toMatchObject({ hasNumber: true, hasFile: true, trips: [{ id: "t1", name: "Miami" }] });
    const exp: any = await runOp(f.ctx, "get_document_expirations", {});
    expect(exp.result.documents.map((d: any) => d.title)).toEqual(["Passport"]);
    expect(exp.result.documents[0].daysUntilExpiry).toBeLessThan(0);
  });
});
