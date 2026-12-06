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

  it("lists an invoice's items and searches them", () => {
    const items = JSON.stringify([
      { description: "Canon EOS R6 body", amount: 2499, category: "Hobbies: Photography" },
      { description: "Battery", amount: 79 },
    ]);
    const [o] = receiptOptions([{ id: "bh", vendor: "B&H Photo", issueDate: "2022-04-06", total: 2578, items }]);
    expect(o.description).toBe("Canon EOS R6 body, Battery");
    expect(o.keywords).toContain("Photography");
    const [bare] = receiptOptions([{ id: "x", vendor: "Shop" }]);
    expect(bare.description).toBeUndefined();
  });
});
