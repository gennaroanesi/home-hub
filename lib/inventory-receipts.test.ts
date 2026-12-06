import { describe, expect, it } from "vitest";
import { receiptLabel, receiptOptions } from "./inventory-receipts";

describe("receipt options", () => {
  it("puts the item's store first, then newest", () => {
    const invoices = [
      { id: "a", vendor: "Costco", issueDate: "2026-11-01", total: 50 },
      { id: "b", vendor: "Best Buy Co.", issueDate: "2026-01-01", total: 999 },
      { id: "c", vendor: "Target", receivedAt: "2026-12-01T10:00:00Z" },
    ];
    expect(receiptOptions(invoices, "best buy").map((o) => o.key)).toEqual(["b", "c", "a"]);
    expect(receiptOptions(invoices).map((o) => o.key)).toEqual(["c", "a", "b"]);
    expect(receiptLabel(invoices[1])).toBe("Best Buy Co. · 2026-01-01 · $999.00");
  });
});
