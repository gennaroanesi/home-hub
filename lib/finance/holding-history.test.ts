import { describe, expect, it } from "vitest";
import { explainPositionChanges, holdingSnapshotRows, impliedPrice, positionChanges } from "./holding-history";

describe("holdingSnapshotRows", () => {
  it("writes every position with its price, and a 0 row for one sold out today", () => {
    const rows = holdingSnapshotRows({
      accountId: "a",
      date: "2026-12-03",
      holdings: [{ holdingKey: "ACME", ticker: "ACME", quantity: 10, marketValue: 4012, costBasisTotal: 3950 }],
      soldOut: ["XYZ", "ACME"],
      capturedAt: "t",
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ holdingKey: "ACME", quantity: 10, price: 401.2, costBasisTotal: 3950 });
    expect(rows[1]).toMatchObject({ holdingKey: "XYZ", ticker: "XYZ", quantity: 0, marketValue: 0 });
  });

  it("has no price without a value or shares", () => {
    expect(impliedPrice(0, 100)).toBeNull();
    expect(impliedPrice(5, null)).toBeNull();
  });
});

describe("positionChanges", () => {
  const row = (date: string, quantity: number, price: number | null = 600, holdingKey = "ACME") => ({ accountId: "a", date, holdingKey, ticker: holdingKey, quantity, price });

  it("finds a vest and a sale between days, skipping days the account has no rows", () => {
    const changes = positionChanges([row("2026-11-14", 10), row("2026-11-15", 110, 650), row("2026-11-18", 110), row("2026-11-20", 80, 640), { ...row("2026-11-14", 5, 40, "FCX"), accountId: "b" }]);
    expect(changes).toEqual([
      { accountId: "a", holdingKey: "ACME", ticker: "ACME", fromDate: "2026-11-14", toDate: "2026-11-15", before: 10, after: 110, delta: 100, price: 650 },
      { accountId: "a", holdingKey: "ACME", ticker: "ACME", fromDate: "2026-11-18", toDate: "2026-11-20", before: 110, after: 80, delta: -30, price: 640 },
    ]);
  });

  it("reads a position missing on a day the account has rows as none held", () => {
    const changes = positionChanges([row("2026-11-14", 3, 50, "FCX"), row("2026-11-15", 3, 50, "FCX"), row("2026-11-15", 61, 400), row("2026-11-16", 61, 402), row("2026-11-16", 3, 50, "FCX")]);
    expect(changes).toEqual([{ accountId: "a", holdingKey: "ACME", ticker: "ACME", fromDate: "2026-11-14", toDate: "2026-11-15", before: 0, after: 61, delta: 61, price: 400 }]);
  });

  it("uses the day before's price for a sale to zero", () => {
    const [c] = positionChanges([row("2026-11-14", 10, 600), row("2026-11-15", 0, null)]);
    expect(c).toMatchObject({ delta: -10, price: 600 });
  });
});

describe("explainPositionChanges (a month shaped like a brokerage statement)", () => {
  // Made-up numbers in the shape of a real month: cash rows as SimpleFIN
  // delivers them (settlement dates), positions on each trade date. No ACME
  // before a vest of four lots (5 + 12 + 14 + 30 = 61 shares at $400,
  // $24,400) shown by the bank as four $0 rows a day early; five sales
  // traded a day or two before their cash settles (one across a holiday),
  // each followed by sweeps to checking; a reinvested XYZ dividend.
  const acme = "ACME CORP CLASS A";
  const sweep = "OVERDRAFT TO INVESTOR CHECKING";
  const rows = [
    { id: "b1", date: "2026-11-02", amount: -9, description: "XYZ MINING INC", category: "Uncategorized" },
    { id: "d1", date: "2026-11-02", amount: 9, description: "XYZ MINING INC", category: "Income" },
    ...[1, 2, 3, 4].map((n) => ({ id: `z${n}`, date: "2026-11-16", amount: 0, description: acme, category: "Income" })),
    { id: "s19", date: "2026-11-19", amount: 3279.9, description: acme, category: "Income: RSUs" },
    { id: "t19", date: "2026-11-19", amount: -3000, description: sweep, category: "Uncategorized" },
    { id: "s20", date: "2026-11-20", amount: 6074.8, description: acme, category: "Income: RSUs" },
    { id: "t20", date: "2026-11-20", amount: -6500, description: sweep, category: "Uncategorized" },
    { id: "s24", date: "2026-11-24", amount: 3509.87, description: acme, category: "Income: RSUs" },
    { id: "t25", date: "2026-11-25", amount: -3500, description: sweep, category: "Uncategorized" },
    { id: "s27", date: "2026-11-27", amount: 5879.75, description: acme, category: "Income: RSUs" },
    { id: "t27a", date: "2026-11-27", amount: -900, description: sweep, category: "Uncategorized" },
    { id: "t27b", date: "2026-11-27", amount: -650, description: sweep, category: "Uncategorized" },
    { id: "s30", date: "2026-11-30", amount: 3207.87, description: acme, category: "Income: RSUs" },
    { id: "t30", date: "2026-11-30", amount: -6000, description: sweep, category: "Uncategorized" },
  ];
  const day = (date: string, acmeShares: number | null, acmePrice: number, xyz = 50.2) => [
    { accountId: "brk", date, holdingKey: "XYZ", ticker: "XYZ", quantity: xyz, price: 45 },
    ...(acmeShares == null ? [] : [{ accountId: "brk", date, holdingKey: "ACME", ticker: "ACME", quantity: acmeShares, price: acmePrice }]),
  ];
  const snaps = [
    ...day("2026-11-01", null, 0, 50),
    ...day("2026-11-03", null, 0),
    ...day("2026-11-16", null, 0),
    ...day("2026-11-17", 61, 400),
    ...day("2026-11-18", 53, 408),
    ...day("2026-11-19", 38, 402),
    ...day("2026-11-21", 38, 399),
    ...day("2026-11-23", 29, 386),
    ...day("2026-11-25", 14, 395),
    ...day("2026-11-27", 6, 404),
    ...day("2026-11-30", 6, 401),
  ];
  const out = explainPositionChanges(positionChanges(snaps), rows, new Map([["brk|ACME", "Acme Corp"]]));
  const view = out.map((c) => [c.holdingKey, c.toDate, c.delta, c.guess, c.cash.map((r) => r.id)]);

  it("finds the vest as 61 shares in, with the four $0 rows, at about its value", () => {
    const vest = out.find((c) => c.guess === "SHARES_IN")!;
    expect(vest).toMatchObject({ holdingKey: "ACME", toDate: "2026-11-17", before: 0, after: 61, delta: 61, value: 24400 });
    expect(vest.noCashRows.map((r) => r.id)).toEqual(["z1", "z2", "z3", "z4"]);
  });

  it("matches every sale to its settlement row, never to a sweep to checking", () => {
    expect(view.filter((v) => v[0] === "ACME" && v[3] !== "SHARES_IN")).toEqual([
      ["ACME", "2026-11-18", -8, "SELL", ["s19"]],
      ["ACME", "2026-11-19", -15, "SELL", ["s20"]],
      ["ACME", "2026-11-23", -9, "SELL", ["s24"]],
      ["ACME", "2026-11-25", -15, "SELL", ["s27"]],
      ["ACME", "2026-11-27", -8, "SELL", ["s30"]],
    ]);
  });

  it("sees the reinvested dividend as a buy", () => {
    expect(view.filter((v) => v[0] === "XYZ")).toEqual([["XYZ", "2026-11-03", 0.2, "BUY", ["b1"]]]);
  });

  it("leaves nothing else for review", () => {
    expect(out.filter((c) => c.guess === "SHARES_IN" || c.guess === "SHARES_OUT")).toHaveLength(1);
  });

  it("leaves shares out with no cash for review", () => {
    const [c] = explainPositionChanges(positionChanges([...day("2026-12-01", 10, 650), ...day("2026-12-02", 0, 650)]), rows);
    expect(c).toMatchObject({ guess: "SHARES_OUT", value: 6500, cash: [] });
  });
});

describe("explainPositionChanges: dust, fund switches, contributions, missing cash", () => {
  const s = (accountId: string, date: string, holdingKey: string, quantity: number, price: number) => ({ accountId, date, holdingKey, ticker: holdingKey, quantity, price });

  it("drops changes worth under a dollar (rounding in the reported shares)", () => {
    const out = explainPositionChanges(positionChanges([s("b", "2026-07-21", "IDX", 1335.6429, 19.33), s("b", "2026-07-22", "IDX", 1335.642, 19.33)]), []);
    expect(out).toEqual([]);
  });

  it("pairs a same-day fund switch in a 401(k) and calls the rest contributions", () => {
    const snaps = [
      s("k", "2026-07-15", "OLDFUND", 1000, 160),
      s("k", "2026-07-16", "OLDFUND", 1010, 160),
      s("k", "2026-07-21", "NEWFUND", 1005, 161),
      s("k", "2026-08-01", "NEWFUND", 1015, 161),
    ];
    const out = explainPositionChanges(positionChanges(snaps), [], { retirementAccountIds: new Set(["k"]) });
    expect(out.map((c) => [c.holdingKey, c.toDate, c.guess, c.exchangedWith])).toEqual([
      ["OLDFUND", "2026-07-16", "CONTRIBUTION", null],
      ["NEWFUND", "2026-07-21", "EXCHANGE", "OLDFUND"],
      ["OLDFUND", "2026-07-21", "EXCHANGE", "NEWFUND"],
      ["NEWFUND", "2026-08-01", "CONTRIBUTION", null],
    ]);
  });

  it("doesn't pair an out and an in of different values, and leaves a brokerage's shares in for review", () => {
    const out = explainPositionChanges(positionChanges([s("b", "2026-06-16", "AAA", 4, 220), s("b", "2026-06-17", "BBB", 25, 69)]), []);
    expect(out.map((c) => c.guess).sort()).toEqual(["SHARES_IN", "SHARES_OUT"]);
  });

  it("says when a change is before the account's first cash row", () => {
    const out = explainPositionChanges(positionChanges([s("b", "2026-08-17", "AAA", 0, 1), s("b", "2026-08-17", "CCC", 1, 10), s("b", "2026-08-18", "AAA", 79, 540), s("b", "2026-08-18", "CCC", 1, 10)]), [{ id: "x", date: "2026-09-01", amount: -5, description: "SOMETHING" }]);
    expect(out).toMatchObject([{ holdingKey: "AAA", guess: "SHARES_IN", cashHistory: false }]);
  });
});

describe("explainPositionChanges: reinvested dividends", () => {
  it("calls a fraction of a share under $100 with no cash a reinvested dividend, but not a whole-share arrival", () => {
    const s = (date: string, holdingKey: string, quantity: number, price: number) => ({ accountId: "b", date, holdingKey, ticker: holdingKey, quantity, price });
    const out = explainPositionChanges(positionChanges([s("2026-07-10", "XYZ", 90, 55), s("2026-07-10", "BIG", 10, 500), s("2026-07-11", "XYZ", 90.6487, 55), s("2026-07-11", "BIG", 10.5, 500)]), []);
    expect(out.map((c) => [c.holdingKey, c.guess])).toEqual([
      ["BIG", "SHARES_IN"],
      ["XYZ", "REINVEST"],
    ]);
  });
});
