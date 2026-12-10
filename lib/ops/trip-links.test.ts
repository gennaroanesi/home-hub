import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { runOp } from "./registry";

/* eslint-disable @typescript-eslint/no-explicit-any */

function table(initial: any[]) {
  const rows = initial.map((r) => ({ ...r }));
  return {
    rows,
    model: {
      list: async () => ({ data: rows, nextToken: null }),
      get: async ({ id }: any) => ({ data: rows.find((r) => r.id === id) ?? null }),
      update: async ({ id, ...patch }: any) => {
        const row = rows.find((r) => r.id === id);
        if (!row) return { data: null };
        Object.assign(row, patch);
        return { data: row };
      },
      delete: async ({ id }: any) => {
        const i = rows.findIndex((r) => r.id === id);
        if (i >= 0) rows.splice(i, 1);
        return { data: { id } };
      },
    },
  };
}

function setup() {
  const t: Record<string, ReturnType<typeof table>> = {
    homeTrip: table([
      { id: "lis", name: "Lisbon", startDate: "2027-01-10", endDate: "2027-01-17", participantIds: ["g"], documentIds: ["pass"], noteIds: ["guide"] },
      { id: "sea", name: "Seattle", startDate: "2027-03-01", endDate: "2027-03-04", participantIds: ["g"], noteIds: ["guide"] },
    ]),
    homeDocument: table([
      { id: "pass", title: "Passport", type: "ID", ownerPersonId: "g", expiresDate: "2027-01-12", s3Key: "home/documents/p.pdf", documentNumber: "X123" },
      { id: "ge", title: "Global Entry", type: "TRAVEL", ownerPersonId: "g", documentNumber: "GE1", isSensitive: true },
      { id: "deed", title: "Deed", type: "PROPERTY", scope: "HOUSEHOLD", isSensitive: false },
    ]),
    homeNote: table([
      { id: "own", parentType: "TRIP", parentId: "lis", title: "Itinerary", content: "Day 1: Alfama", updatedAt: "2026-12-01" },
      { id: "guide", title: "Portugal guide", content: "Pastéis de nata", updatedAt: "2026-11-01" },
      { id: "other", title: "Wifi", content: "pw" },
    ]),
    homeChecklist: table([]),
    homePerson: table([{ id: "g", name: "Gennaro", cognitoUsername: "gen", groups: ["home-users"] }]),
  };
  const ctx: OpContext = {
    client: { models: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.model])) },
    storage: { storeFromUrl: async () => "", copyUpload: async () => "", deleteFile: async () => {} } as any,
    actor: { via: "web", username: "gen" },
  };
  return { ctx, t };
}

describe("trip links", () => {
  it("lists a trip's documents (no numbers), its own and linked artifacts, and suggestions", async () => {
    const { ctx } = setup();
    const r: any = await runOp(ctx, "list_trip_links", { tripId: "lis" });
    expect(r.result.documents).toEqual([
      expect.objectContaining({ id: "pass", title: "Passport", expiresBeforeTripEnds: true, sensitive: true, hasFile: true, hasNumber: true }),
    ]);
    expect(JSON.stringify(r.result)).not.toContain("X123");
    expect(r.result.artifacts.map((a: any) => [a.id, a.via])).toEqual([["own", "TRIP"], ["guide", "LINKED"]]);
    expect(r.result.suggestedDocuments.map((d: any) => d.id)).toEqual(["ge"]);
  });

  it("links and unlinks without duplicates, and refuses unknown ids", async () => {
    const { ctx, t } = setup();
    const r: any = await runOp(ctx, "set_trip_links", { tripId: "lis", addDocumentIds: ["ge", "pass"], removeNoteIds: ["guide"], addNoteIds: ["other"] });
    expect(r.result).toEqual({ tripId: "lis", documentIds: ["pass", "ge"], noteIds: ["other"] });
    expect(t.homeTrip.rows[0].documentIds).toEqual(["pass", "ge"]);
    const bad: any = await runOp(ctx, "set_trip_links", { tripId: "lis", addNoteIds: ["nope"] });
    expect(bad.error).toMatch(/No artifact/);
  });

  it("list_notes for a trip includes the artifacts linked to it", async () => {
    const { ctx } = setup();
    const r: any = await runOp(ctx, "list_notes", { parentType: "TRIP", parentId: "sea" });
    expect(r.result.notes.map((n: any) => n.id)).toEqual(["guide"]);
  });

  it("deleting a document or an artifact takes it off every trip", async () => {
    const { ctx, t } = setup();
    await runOp(ctx, "delete_note", { noteId: "guide" });
    expect(t.homeTrip.rows.map((x) => x.noteIds)).toEqual([[], []]);
    expect(t.homeNote.rows.map((n) => n.id)).toEqual(["own", "other"]);
    await runOp(ctx, "delete_document", { documentId: "pass" });
    expect(t.homeTrip.rows[0].documentIds).toEqual([]);
  });
});
