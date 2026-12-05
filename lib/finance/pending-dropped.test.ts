import { describe, expect, it } from "vitest";
import { droppedPendingRows } from "./sync-engine";

// Window Nov 21 → Dec 5; rows are what the sync read back for one account.
const row = (id: string, date: string, status = "PENDING", sf: string | null = id) => ({ id, date, status, sfTransactionId: sf });

describe("pending rows the bank dropped", () => {
  const stored = [
    row("old", "2026-11-16"), // before the window: never fetched again
    row("edge", "2026-11-22"), // first days of the window: provisional dates, keep for now
    row("gone", "2026-11-26"), // in the window and missing: released or re-issued
    row("still", "2026-12-02"), // still reported
    row("posted", "2026-11-26", "POSTED"),
    row("manual", "2026-11-26", "PENDING", null), // not from SimpleFIN
  ];

  it("drops pending rows the fetch no longer returns, outside the edge days", () => {
    const out = droppedPendingRows(stored, new Set(["still", "x"]), "2026-11-21");
    expect(out.map((r) => r.id)).toEqual(["old", "gone"]);
  });

  it("drops nothing when the bank returned no transactions for the account", () => {
    expect(droppedPendingRows(stored, new Set(), "2026-11-21")).toEqual([]);
  });
});
