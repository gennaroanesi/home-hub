import { describe, expect, it } from "vitest";
import { attachmentParents, filterAttachments, formatFileSize } from "./attachment-list";

const none = { trips: [], legs: [], reservations: [], events: [], tasks: [], visits: [], labs: [], careItems: [], pregnancies: [], people: [], pets: [], petMeds: [], petVaccines: [] };

describe("attachment list", () => {
  const parents = attachmentParents({
    ...none,
    trips: [{ id: "t1", name: "Italy" }],
    legs: [{ id: "l1", tripId: "t1", flightNumber: "AA 100", airline: null }],
    tasks: [{ id: "k1", title: "Taxes" }],
    pets: [{ id: "p1", name: "Rex" }],
    petMeds: [{ id: "m1", petId: "p1", name: "Heartgard" }],
  });
  it("names each parent and links where the web shows it", () => {
    expect(parents.l1).toEqual({ type: "Trip Leg", name: "Italy — AA 100", href: "/trips/t1" });
    expect(parents.k1.href).toBe("/tasks?task=k1");
    expect(parents.m1).toEqual({ type: "Pet medication", name: "Rex — Heartgard" });
  });
  it("filters by type and search", () => {
    const rows = [
      { parentId: "t1", parentType: "TRIP", filename: "boarding.pdf" },
      { parentId: "k1", parentType: "TASK", filename: "w2.pdf", caption: "W-2" },
    ];
    expect(filterAttachments(rows, { type: "TASK" }, parents).map((a) => a.filename)).toEqual(["w2.pdf"]);
    expect(filterAttachments(rows, { q: "italy" }, parents).map((a) => a.filename)).toEqual(["boarding.pdf"]);
    expect(filterAttachments(rows, { type: "all", q: "w-2" }, parents)).toHaveLength(1);
  });
  it("formats sizes", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(340 * 1024)).toBe("340 KB");
    expect(formatFileSize(null)).toBe("");
  });
});
