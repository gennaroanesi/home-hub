import { describe, expect, it } from "vitest";
import {
  formatSavedAgo,
  keepSensitiveFiles,
  localFileName,
  offlineDocumentIds,
  packExpired,
  queueTick,
  shouldAutoSave,
  tripDocumentChoices,
  withQueuedTicks,
  type OfflineFile,
} from "./trip-offline";

const trip = { startDate: "2026-12-20", endDate: "2026-12-27", participantIds: ["me", "cris"] };

describe("tripDocumentChoices", () => {
  const docs = [
    { id: "pass-me", title: "Passport", type: "ID", scope: "PERSONAL", ownerPersonId: "me", expiresDate: "2030-01-01" },
    { id: "pass-old", title: "Old passport", type: "ID", scope: "PERSONAL", ownerPersonId: "me", expiresDate: "2026-12-24" },
    { id: "ge-other", title: "Global Entry", type: "TRAVEL", scope: "PERSONAL", ownerPersonId: "someone-else" },
    { id: "ins", title: "Travel insurance", type: "TRAVEL", scope: "HOUSEHOLD" },
    { id: "deed", title: "Deed", type: "PROPERTY", scope: "HOUSEHOLD" },
  ];

  it("offers travel documents of the trip's people first and ticks the ones still valid", () => {
    const { offered, picked } = tripDocumentChoices(docs, trip);
    expect(offered.map((d) => d.id)).toEqual(["pass-old", "pass-me", "ins", "deed", "ge-other"]);
    expect(picked).toEqual(["pass-me", "ins"]);
  });

  it("starts from the documents linked to the trip when there are some", () => {
    const { offered, picked } = tripDocumentChoices(docs, { ...trip, documentIds: ["deed", "ge-other"] });
    expect(picked).toEqual(["deed", "ge-other"]);
    expect(offered.slice(0, 2).map((d) => d.id)).toEqual(["deed", "ge-other"]);
    expect(offlineDocumentIds(["pass-me"], { documentIds: ["deed", null, "pass-me"] })).toEqual(["pass-me", "deed"]);
  });

  it("takes anyone's travel documents when the trip names nobody", () => {
    expect(tripDocumentChoices(docs, { ...trip, participantIds: [] }).picked).toEqual(["ge-other", "pass-me", "ins"]);
  });
});

describe("offline ticks", () => {
  const lists = [{ id: "c", name: "Packing", items: [{ id: "a", text: "Charger", section: null, isDone: false, sortOrder: 0 }, { id: "b", text: "Socks", section: null, isDone: true, sortOrder: 1 }] }];

  it("keeps the latest tick per item and shows it on the saved lists", () => {
    let q = queueTick([], { tripId: "t", checklistId: "c", itemId: "a", done: true, at: "1" });
    q = queueTick(q, { tripId: "t", checklistId: "c", itemId: "b", done: false, at: "2" });
    q = queueTick(q, { tripId: "t", checklistId: "c", itemId: "a", done: false, at: "3" });
    expect(q.map((t) => [t.itemId, t.done])).toEqual([["b", false], ["a", false]]);
    q = queueTick(q, { tripId: "t", checklistId: "c", itemId: "a", done: true, at: "4" });
    expect(withQueuedTicks(lists, q)[0].items.map((i) => i.isDone)).toEqual([true, false]);
  });
});

describe("saving on its own", () => {
  it("saves a trip of mine from two days before it starts until it ends", () => {
    expect(shouldAutoSave(trip, "2026-12-17", "me")).toBe(false);
    expect(shouldAutoSave(trip, "2026-12-18", "me")).toBe(true);
    expect(shouldAutoSave(trip, "2026-12-27", "me")).toBe(true);
    expect(shouldAutoSave(trip, "2026-12-28", "me")).toBe(false);
    expect(shouldAutoSave(trip, "2026-12-20", "other")).toBe(false);
    expect(shouldAutoSave({ ...trip, participantIds: [] }, "2026-12-20", null)).toBe(true);
  });

  it("deletes a saved trip the day after the day after it ends", () => {
    expect(packExpired({ trip: { id: "t", name: "x", ...trip } }, "2026-12-28")).toBe(false);
    expect(packExpired({ trip: { id: "t", name: "x", ...trip } }, "2026-12-29")).toBe(true);
  });

  it("keeps sensitive documents already saved when it can't ask Duo", () => {
    const f = (id: string, over: Partial<OfflineFile>): OfflineFile => ({ id, kind: "document", label: id, filename: id, contentType: null, localName: `${id}.pdf`, sizeBytes: 1, sensitive: true, documentId: id, ...over });
    const prev = [f("p", {}), f("gone", {}), f("open", { sensitive: false }), f("failed", { localName: null, hasNumber: false })];
    expect(keepSensitiveFiles(prev, ["p", "open", "failed"]).map((x) => x.id)).toEqual(["p"]);
  });
});

describe("names", () => {
  it("makes safe local file names", () => {
    expect(localFileName({ id: "att:1/2", filename: "Boarding pass: AA/100.pdf" })).toBe("att_1_2-Boarding pass_ AA_100.pdf");
  });

  it("says how long ago it was saved", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(formatSavedAgo("2026-12-10T11:59:50Z", now)).toBe("just now");
    expect(formatSavedAgo("2026-12-10T11:15:00Z", now)).toBe("45 min ago");
    expect(formatSavedAgo("2026-12-10T09:00:00Z", now)).toBe("3h ago");
    expect(formatSavedAgo("2026-12-09T10:00:00Z", now)).toBe("1 day ago");
  });
});
