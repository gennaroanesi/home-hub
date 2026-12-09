import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { runOp } from "./registry";

/* eslint-disable @typescript-eslint/no-explicit-any */

// A data client over in-memory tables: list filters with eq / contains, get, create, update, delete.
function fakeCtx(seed: Record<string, any[]>) {
  const tables: Record<string, Map<string, any>> = {};
  const table = (name: string) => (tables[name] ??= new Map());
  for (const [name, rows] of Object.entries(seed)) for (const r of rows) table(name).set(r.id, { ...r });
  const match = (row: any, filter: Record<string, any> = {}) =>
    Object.entries(filter).every(([k, c]) => ("eq" in c ? row[k] === c.eq : (row[k] ?? []).includes(c.contains)));
  const models = new Proxy({} as Record<string, any>, {
    get: (_, name: string) => ({
      async list({ filter }: { filter?: any } = {}) {
        return { data: [...table(name).values()].filter((r) => match(r, filter)), nextToken: null };
      },
      async get({ id }: { id: string }) {
        return { data: table(name).get(id) ?? null };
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
  const deletedFiles: string[] = [];
  const ctx: OpContext = {
    client: { models },
    storage: { storeFromUrl: async () => "", copyUpload: async () => "", deleteObject: async (k) => void deletedFiles.push(k) },
    actor: { via: "mobile" },
  };
  const ids = (name: string) => [...table(name).keys()].sort();
  return { ctx, tables, ids, deletedFiles };
}

describe("delete_trip", () => {
  it("takes its legs, reservations and everything hanging off them; unlinks the rest", async () => {
    const f = fakeCtx({
      homeTrip: [{ id: "t1", name: "Rome" }],
      homeTripLeg: [{ id: "l1", tripId: "t1" }, { id: "l9", tripId: "other" }],
      homeTripReservation: [{ id: "r1", tripId: "t1" }],
      homeReminder: [{ id: "rem1", parentId: "t1" }, { id: "rem2", parentId: "l1" }, { id: "rem9", parentId: "x" }],
      homeNote: [{ id: "n1", parentId: "t1" }, { id: "n2", parentId: "r1" }],
      homeAttachment: [
        { id: "a1", parentId: "t1", s3Key: "home/attachments/TRIP/t1/a.pdf" },
        { id: "a2", parentId: "r1", s3Key: "home/attachments/shared.pdf" },
        { id: "a3", parentId: "x", s3Key: "home/attachments/shared.pdf" },
      ],
      homeChecklist: [{ id: "c1", entityId: "t1" }],
      homeChecklistItem: [{ id: "ci1", checklistId: "c1" }, { id: "ci2", checklistId: "c1" }],
      homeWardrobeTripPlan: [{ id: "p1", tripId: "t1" }],
      homeCalendarEvent: [{ id: "e1", tripId: "t1" }],
      homeCalendarDay: [{ id: "d1", tripId: "t1" }],
      homeFinanceSpendGroup: [],
      homeAlbum: [{ id: "al1", tripIds: ["t1", "t2"] }],
    });
    const out: any = await runOp(f.ctx, "delete_trip", { tripId: "t1" });
    expect(out.result).toMatchObject({ deleted: { id: "t1", name: "Rome" }, legsDeleted: 1, reservationsDeleted: 1, checklistsDeleted: 1 });
    expect(f.ids("homeTrip")).toEqual([]);
    expect(f.ids("homeTripLeg")).toEqual(["l9"]);
    expect(f.ids("homeReminder")).toEqual(["rem9"]);
    expect(f.ids("homeNote")).toEqual([]);
    expect(f.ids("homeAttachment")).toEqual(["a3"]);
    expect(f.deletedFiles).toEqual(["home/attachments/TRIP/t1/a.pdf"]); // the shared file stays
    expect(f.ids("homeChecklistItem")).toEqual([]);
    expect(f.ids("homeWardrobeTripPlan")).toEqual([]);
    expect(f.tables.homeCalendarEvent.get("e1").tripId).toBeNull();
    expect(f.tables.homeCalendarDay.get("d1").tripId).toBeNull();
    expect(f.tables.homeAlbum.get("al1").tripIds).toEqual(["t2"]);
  });
});

describe("delete_document", () => {
  it("deletes the row and its file", async () => {
    const f = fakeCtx({ homeDocument: [{ id: "d1", title: "Passport", s3Key: "home/documents/p.pdf" }], homeChecklist: [] });
    const out: any = await runOp(f.ctx, "delete_document", { documentId: "d1" });
    expect(out.result).toEqual({ deleted: { id: "d1", name: "Passport" }, fileDeleted: true });
    expect(f.deletedFiles).toEqual(["home/documents/p.pdf"]);
  });

  it("deletes a replaced file but never the current one", async () => {
    const f = fakeCtx({ homeDocument: [{ id: "d1", title: "Passport", s3Key: "home/documents/new.pdf" }] });
    expect(((await runOp(f.ctx, "delete_document_file", { documentId: "d1", s3Key: "home/documents/new.pdf" })) as any).error).toMatch(/current file/);
    expect(((await runOp(f.ctx, "delete_document_file", { documentId: "d1", s3Key: "home/wardrobe/x.jpg" })) as any).error).toMatch(/Not a document/);
    await runOp(f.ctx, "delete_document_file", { documentId: "d1", s3Key: "home/documents/old.pdf" });
    expect(f.deletedFiles).toEqual(["home/documents/old.pdf"]);
  });
});

describe("delete_event", () => {
  it("refuses an event from a read-only feed", async () => {
    const f = fakeCtx({ homeCalendarEvent: [{ id: "e1", title: "School holiday", feedId: "f1" }], homeCalendarFeed: [{ id: "f1", name: "School" }] });
    const out: any = await runOp(f.ctx, "delete_event", { eventId: "e1" });
    expect(out.error).toMatch(/read-only calendar "School"/);
    expect(f.ids("homeCalendarEvent")).toEqual(["e1"]);
  });

  it("deletes an app event and unlinks the visit pointing at it", async () => {
    const f = fakeCtx({ homeCalendarEvent: [{ id: "e1", title: "OB visit" }], homeMedicalVisit: [{ id: "v1", eventId: "e1" }], homeReminder: [{ id: "r1", parentId: "e1" }] });
    await runOp(f.ctx, "delete_event", { eventId: "e1" });
    expect(f.ids("homeCalendarEvent")).toEqual([]);
    expect(f.ids("homeReminder")).toEqual([]);
    expect(f.tables.homeMedicalVisit.get("v1").eventId).toBeNull();
  });
});

describe("delete_contact", () => {
  it("won't delete a household member", async () => {
    const f = fakeCtx({ homePerson: [{ id: "p1", name: "Cristine", groups: ["home-users"] }] });
    expect(((await runOp(f.ctx, "delete_contact", { personId: "p1" })) as any).error).toMatch(/household/);
  });

  it("removes relationships both ways and unlinks photo tags", async () => {
    const f = fakeCtx({
      homePerson: [{ id: "p1", name: "Ana" }],
      homePersonRelationship: [{ id: "x1", personId: "p1", relatedPersonId: "p2" }, { id: "x2", personId: "p3", relatedPersonId: "p1" }, { id: "x3", personId: "p2", relatedPersonId: "p3" }],
      homePhotoFace: [{ id: "f1", personId: "p1", photoId: "ph" }],
    });
    await runOp(f.ctx, "delete_contact", { personId: "p1" });
    expect(f.ids("homePersonRelationship")).toEqual(["x3"]);
    expect(f.tables.homePhotoFace.get("f1").personId).toBeNull();
  });
});

describe("delete_photos", () => {
  it("drops album links, faces and covers, and the file", async () => {
    const f = fakeCtx({
      homePhoto: [{ id: "ph1", s3key: "home/photos/unfiled/a.jpg" }],
      homeAlbumPhoto: [{ id: "j1", photoId: "ph1", albumId: "al1" }],
      homePhotoFace: [{ id: "f1", photoId: "ph1" }],
      homeAlbum: [{ id: "al1", coverPhotoId: "ph1" }],
    });
    const out: any = await runOp(f.ctx, "delete_photos", { photoIds: ["ph1", "missing"] });
    expect(out.result).toEqual({ deleted: ["ph1"], filesDeleted: 1 });
    expect(f.ids("homeAlbumPhoto")).toEqual([]);
    expect(f.ids("homePhotoFace")).toEqual([]);
    expect(f.tables.homeAlbum.get("al1").coverPhotoId).toBeNull();
  });
});

describe("delete_task / delete_shopping_list / delete_checklist", () => {
  it("take their children with them", async () => {
    const f = fakeCtx({
      homeTask: [{ id: "t1", title: "Filters" }],
      homeTaskOccurrence: [{ id: "o1", taskId: "t1" }],
      homeShoppingList: [{ id: "s1", name: "HEB" }],
      homeShoppingItem: [{ id: "i1", listId: "s1" }, { id: "i2", listId: "s2" }],
      homeChecklist: [{ id: "c1", name: "Packing" }],
      homeChecklistItem: [{ id: "ci1", checklistId: "c1" }],
    });
    await runOp(f.ctx, "delete_task", { taskId: "t1" });
    expect(((await runOp(f.ctx, "delete_shopping_list", { listId: "s1" })) as any).result.itemsDeleted).toBe(1);
    expect(((await runOp(f.ctx, "delete_checklist", { checklistId: "c1" })) as any).result.itemsDeleted).toBe(1);
    expect(f.ids("homeTaskOccurrence")).toEqual([]);
    expect(f.ids("homeShoppingItem")).toEqual(["i2"]);
    expect(f.ids("homeChecklist")).toEqual([]);
  });
});

describe("delete_wardrobe_items", () => {
  it("deletes each piece like delete_wardrobe_item, taking it out of looks and plans", async () => {
    const f = fakeCtx({
      homeWardrobeItem: [
        { id: "w1", ownerPersonId: "p", name: "Tee", imageKeys: ["home/wardrobe/w1.jpg"] },
        { id: "w2", ownerPersonId: "p", name: "Polo", imageKeys: [] },
        { id: "w3", ownerPersonId: "p", name: "Chino", imageKeys: [] },
      ],
      homeWardrobeLook: [{ id: "l1", itemIds: ["w1", "w3"] }],
      homeWardrobeTripPlan: [{ id: "tp", personId: "p", packItemIds: ["w2", "w3"], packedItemIds: [], pickedItemIds: [], pickedCopies: '{"w2":2}' }],
    });
    const out: any = await runOp(f.ctx, "delete_wardrobe_items", { itemIds: ["w1", "w2", "gone"] });
    expect(out.result).toEqual({ deleted: 2, looksChanged: 1, photosDeleted: 1, missing: ["gone"] });
    expect(f.ids("homeWardrobeItem")).toEqual(["w3"]);
    expect(f.tables.homeWardrobeLook.get("l1").itemIds).toEqual(["w3"]);
    expect(f.tables.homeWardrobeTripPlan.get("tp")).toMatchObject({ packItemIds: ["w3"], pickedCopies: "{}" });
    expect(f.deletedFiles).toEqual(["home/wardrobe/w1.jpg"]);
  });
});
