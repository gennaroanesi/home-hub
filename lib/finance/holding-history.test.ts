import { describe, expect, it } from "vitest";
import { holdingSnapshotRows, impliedPrice, positionChanges } from "./holding-history";

describe("holdingSnapshotRows", () => {
  it("writes every position with its price, and a 0 row for one sold out today", () => {
    const rows = holdingSnapshotRows({
      accountId: "a",
      date: "2026-12-03",
      holdings: [{ holdingKey: "META", ticker: "META", quantity: 10, marketValue: 6463, costBasisTotal: 6416.9 }],
      soldOut: ["FCX", "META"],
      capturedAt: "t",
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ holdingKey: "META", quantity: 10, price: 646.3, costBasisTotal: 6416.9 });
    expect(rows[1]).toMatchObject({ holdingKey: "FCX", ticker: "FCX", quantity: 0, marketValue: 0 });
  });

  it("has no price without a value or shares", () => {
    expect(impliedPrice(0, 100)).toBeNull();
    expect(impliedPrice(5, null)).toBeNull();
  });
});

describe("positionChanges", () => {
  const row = (date: string, quantity: number, price: number | null = 600, holdingKey = "META") => ({ accountId: "a", date, holdingKey, ticker: holdingKey, quantity, price });

  it("finds a vest and a sale between days, skipping days without a row", () => {
    const changes = positionChanges([row("2026-11-14", 10), row("2026-11-15", 110, 650), row("2026-11-18", 110), row("2026-11-20", 80, 640), row("2026-11-14", 5, 40, "FCX")]);
    expect(changes).toEqual([
      { accountId: "a", holdingKey: "META", ticker: "META", fromDate: "2026-11-14", toDate: "2026-11-15", before: 10, after: 110, delta: 100, price: 650 },
      { accountId: "a", holdingKey: "META", ticker: "META", fromDate: "2026-11-18", toDate: "2026-11-20", before: 110, after: 80, delta: -30, price: 640 },
    ]);
  });

  it("uses the day before's price for a sale to zero", () => {
    const [c] = positionChanges([row("2026-11-14", 10, 600), row("2026-11-15", 0, null)]);
    expect(c).toMatchObject({ delta: -10, price: 600 });
  });
});
