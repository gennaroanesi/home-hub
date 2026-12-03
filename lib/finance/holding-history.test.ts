import { describe, expect, it } from "vitest";
import { explainPositionChanges, holdingSnapshotRows, impliedPrice, positionChanges } from "./holding-history";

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

describe("explainPositionChanges (Schwab, November 2026 rows)", () => {
  // The account's real cash rows. Positions are reconstructed: 10 META
  // held, a 68-share vest on Nov 16 (Schwab's $0 rows), then sold down to
  // the 10 held today; closes a few % off the fill prices.
  const rows = [
    { id: "z1", date: "2026-11-16", amount: 0, description: "META PLATFORMS INC CLASS A", category: "Income" },
    { id: "z2", date: "2026-11-16", amount: 0, description: "META PLATFORMS INC CLASS A", category: "Income" },
    { id: "s19", date: "2026-11-19", amount: 6199.87, description: "META PLATFORMS INC CLASS A", category: "Income: RSUs" },
    { id: "t19", date: "2026-11-19", amount: -6000, description: "OVERDRAFT TO INVESTOR CHECKING 1079", category: "Uncategorized" },
    { id: "s20", date: "2026-11-20", amount: 12599.74, description: "META PLATFORMS INC CLASS A", category: "Income: RSUs" },
    { id: "t20", date: "2026-11-20", amount: -13000, description: "OVERDRAFT TO INVESTOR CHECKING 1079", category: "Uncategorized" },
    { id: "s24", date: "2026-11-24", amount: 6544.87, description: "META PLATFORMS INC CLASS A", category: "Income: RSUs" },
    { id: "t25", date: "2026-11-25", amount: -5000, description: "OVERDRAFT TO INVESTOR CHECKING 1079", category: "Uncategorized" },
    { id: "s27", date: "2026-11-27", amount: 11899.75, description: "META PLATFORMS INC CLASS A", category: "Income: RSUs" },
    { id: "t27", date: "2026-11-27", amount: -1388.5, description: "OVERDRAFT TO INVESTOR CHECKING 1079", category: "Uncategorized" },
    { id: "s30", date: "2026-11-30", amount: 6305.77, description: "META PLATFORMS INC CLASS A", category: "Income: RSUs" },
    { id: "t30", date: "2026-11-30", amount: -10000, description: "OVERDRAFT TO INVESTOR CHECKING 1079", category: "Uncategorized" },
    { id: "d1", date: "2026-11-02", amount: 11.28, description: "FREEPORT-MCMORAN INC", category: "Income" },
    { id: "b1", date: "2026-11-02", amount: -11.28, description: "FREEPORT-MCMORAN INC", category: "Uncategorized" },
  ];
  const snap = (date: string, quantity: number, price: number, holdingKey = "META") => ({ accountId: "schwab", date, holdingKey, ticker: holdingKey, quantity, price });
  const snaps = [
    snap("2026-11-14", 10, 600),
    snap("2026-11-17", 78, 610),
    snap("2026-11-19", 68, 612),
    snap("2026-11-20", 48, 641),
    snap("2026-11-21", 48, 645),
    snap("2026-11-24", 38, 640),
    snap("2026-11-27", 20, 675),
    snap("2026-11-30", 10, 646.3),
    snap("2026-12-01", 10, 650),
    snap("2026-11-01", 75.1433, 53, "FCX"),
    snap("2026-11-03", 75.3557, 53.1, "FCX"),
  ];
  const out = explainPositionChanges(positionChanges(snaps), rows, new Map([["schwab|META", "Meta Platforms Inc"]]));
  const view = out.map((c) => ({ key: c.holdingKey, to: c.toDate, delta: c.delta, guess: c.guess, cash: c.cash.map((r) => r.id), noCash: c.noCashRows.map((r) => r.id) }));

  it("calls the vest shares in (no cash), pointing at Schwab's $0 rows", () => {
    expect(view.find((v) => v.to === "2026-11-17")).toEqual({ key: "META", to: "2026-11-17", delta: 68, guess: "SHARES_IN", cash: [], noCash: ["z1", "z2"] });
    expect(out.find((c) => c.toDate === "2026-11-17")!.value).toBe(41480);
  });

  it("matches each day's drop to that day's sale, never to a transfer out", () => {
    expect(view.filter((v) => v.key === "META" && v.delta < 0).map((v) => [v.to, v.delta, v.guess, v.cash])).toEqual([
      ["2026-11-19", -10, "SELL", ["s19"]],
      ["2026-11-20", -20, "SELL", ["s20"]],
      ["2026-11-24", -10, "SELL", ["s24"]],
      ["2026-11-27", -18, "SELL", ["s27"]],
      ["2026-11-30", -10, "SELL", ["s30"]],
    ]);
  });

  it("sees a reinvested dividend as a small buy", () => {
    expect(view.find((v) => v.key === "FCX")).toMatchObject({ guess: "BUY", cash: ["b1"] });
  });

  it("leaves shares out with no cash for review", () => {
    const [c] = explainPositionChanges(positionChanges([snap("2026-12-01", 10, 650), snap("2026-12-02", 0, 650)]), rows);
    expect(c).toMatchObject({ guess: "SHARES_OUT", value: 6500, cash: [] });
  });
});
