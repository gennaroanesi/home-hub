import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { runOp } from "./registry";

/* eslint-disable @typescript-eslint/no-explicit-any */

// Made-up numbers in the shape of a brokerage month: no ACME, a vest of 61
// shares, then two sales whose cash (tagged as RSU income, like the bank's
// rule does today) settles a day later, and a sweep to checking.
function setup() {
  const tables: Record<string, any[]> = {
    homeFinanceAccount: [{ id: "brk", name: "Brokerage", type: "BROKERAGE", active: true, ownerPersonIds: ["p1"] }],
    homeFinanceHolding: [{ accountId: "brk", holdingKey: "ACME", ticker: "ACME", description: "Acme Corp", quantity: 38, marketValue: 15200 }],
    homeFinanceHoldingSnapshot: [
      ...["2026-11-14", "2026-11-17", "2026-11-18", "2026-11-19"].map((date) => ({ accountId: "brk", date, holdingKey: "XYZ", ticker: "XYZ", quantity: 50, price: 45 })),
      { accountId: "brk", date: "2026-11-17", holdingKey: "ACME", ticker: "ACME", quantity: 61, price: 402 },
      { accountId: "brk", date: "2026-11-18", holdingKey: "ACME", ticker: "ACME", quantity: 53, price: 408 },
      { accountId: "brk", date: "2026-11-19", holdingKey: "ACME", ticker: "ACME", quantity: 38, price: 402 },
    ],
    homeFinanceTransaction: [
      { id: "z1", accountId: "brk", date: "2026-11-16", amount: 0, description: "ACME CORP CLASS A", category: "Income", status: "POSTED", sfTransactionId: "s-z1" },
      { id: "s19", accountId: "brk", date: "2026-11-19", amount: 3279.9, description: "ACME CORP CLASS A", category: "Income: RSUs", categorySource: "MANUAL", status: "POSTED", sfTransactionId: "s-19" },
      { id: "t19", accountId: "brk", date: "2026-11-19", amount: -3000, description: "OVERDRAFT TO INVESTOR CHECKING", category: "Uncategorized", status: "POSTED", sfTransactionId: "s-t19" },
      { id: "s20", accountId: "brk", date: "2026-11-20", amount: 6074.8, description: "ACME CORP CLASS A", category: "Income: RSUs", categorySource: "RULE", status: "POSTED", sfTransactionId: "s-20" },
    ],
    homeFinancePositionReview: [],
  };
  let n = 0;
  const model = (name: string) => {
    const rows = (tables[name] ??= []);
    const key = (r: any) => r.id ?? `${r.accountId}|${r.holdingKey}`;
    return {
      list: async () => ({ data: rows, nextToken: null }),
      get: async ({ id }: any) => ({ data: rows.find((r) => key(r) === id) ?? null }),
      delete: async ({ id }: any) => {
        const i = rows.findIndex((r) => r.id === id);
        if (i >= 0) rows.splice(i, 1);
        return { data: { id } };
      },
      create: async (row: any) => {
        const saved = { id: row.id ?? `${name}-${++n}`, ...row };
        rows.push(saved);
        return { data: saved };
      },
      update: async ({ id, ...patch }: any) => {
        const row = rows.find((r) => r.id === id);
        if (!row) return { data: null, errors: [{ message: "not found" }] };
        Object.assign(row, patch);
        return { data: row };
      },
      listHomeFinanceTransactionByAccountIdAndDate: async ({ accountId }: any) => ({ data: rows.filter((r) => r.accountId === accountId), nextToken: null }),
    };
  };
  const models = Object.fromEntries(Object.keys(tables).map((m) => [m, model(m)]));
  const ctx: OpContext = { client: { models }, storage: { storeFromUrl: async () => "", copyUpload: async () => "" }, actor: { via: "web", personName: "Gennaro" } };
  const run = async (op: string, input: any) => {
    const r: any = await runOp(ctx, op, input);
    if ("error" in r) throw new Error(r.error);
    return r.result;
  };
  const tx = (id: string) => tables.homeFinanceTransaction.find((t) => t.id === id);
  return { tables, run, tx };
}

const KEY = { accountId: "brk", holdingKey: "ACME", date: "2026-11-17" };

describe("investment review", () => {
  it("lists the vest as open and the sales as matched", async () => {
    const { run } = setup();
    const r = await run("list_finance_position_changes", { from: "2026-11-01", to: "2026-11-30" });
    expect(r.open).toBe(1);
    expect(r.changes.map((c: any) => [c.toDate, c.holdingKey, c.delta, c.guess, c.open])).toEqual([
      ["2026-11-19", "ACME", -15, "SELL", false],
      ["2026-11-18", "ACME", -8, "SELL", false],
      ["2026-11-17", "ACME", 61, "SHARES_IN", true],
    ]);
  });

  it("records a vest at the statement's value as income, once, and moves its sales off income", async () => {
    const { run, tx } = setup();
    const r = await run("review_finance_position_change", { ...KEY, kind: "VEST", value: 24400 });
    expect(r).toMatchObject({ kind: "VEST", value: 24400, transactionId: "vest-brk-ACME-2026-11-17" });
    expect(r.salesRetagged.map((s: any) => s.id).sort()).toEqual(["s19", "s20"]);
    expect(tx("vest-brk-ACME-2026-11-17")).toMatchObject({ amount: 24400, category: "Income: RSUs", type: "INCOME", date: "2026-11-17", description: "RSU vest: 61 ACME at $400.00" });
    expect([tx("s19").category, tx("s20").category, tx("t19").category]).toEqual(["Investments: Sale", "Investments: Sale", "Uncategorized"]);

    // Confirming again with a corrected value updates the same row.
    await run("review_finance_position_change", { ...KEY, kind: "VEST", shares: 61, price: 401 });
    expect(tx("vest-brk-ACME-2026-11-17").amount).toBe(24461);

    const list = await run("list_finance_position_changes", { from: "2026-11-01", to: "2026-11-30" });
    expect(list.open).toBe(0);
    expect(list.changes.find((c: any) => c.toDate === "2026-11-17").review).toMatchObject({ kind: "VEST", value: 24461, salesRetagged: 2 });
  });

  it("undoes a vest: its row goes and the sales count as before", async () => {
    const { run, tx, tables } = setup();
    await run("review_finance_position_change", { ...KEY, kind: "VEST", value: 24400 });
    const r = await run("clear_finance_position_review", KEY);
    expect(r).toEqual({ cleared: true, salesRestored: 2 });
    expect(tx("vest-brk-ACME-2026-11-17")).toBeUndefined();
    expect([tx("s19"), tx("s20")].map((t) => [t.category, t.categorySource])).toEqual([
      ["Income: RSUs", "MANUAL"],
      ["Income: RSUs", "RULE"],
    ]);
    expect(tables.homeFinancePositionReview).toHaveLength(0);
  });

  it("changing a vest to 'moved in' removes its income row", async () => {
    const { run, tx } = setup();
    await run("review_finance_position_change", { ...KEY, kind: "VEST", value: 24400 });
    await run("review_finance_position_change", { ...KEY, kind: "MOVED_IN" });
    expect(tx("vest-brk-ACME-2026-11-17")).toBeUndefined();
    expect(tx("s19").category).toBe("Income: RSUs");
  });

  it("refuses an answer that doesn't fit the direction, or a change that isn't there", async () => {
    const { run } = setup();
    await expect(run("review_finance_position_change", { ...KEY, kind: "SELL" })).rejects.toThrow(/doesn't fit shares coming in/);
    await expect(run("review_finance_position_change", { ...KEY, date: "2026-11-15", kind: "VEST" })).rejects.toThrow(/No change in ACME on 2026-11-15/);
  });
});

describe("dayBulkAnswers", () => {
  it("offers 'all sold' for two or more open changes going out the same day", async () => {
    const { dayBulkAnswers } = await import("../finance/position-review");
    const c = (delta: number, guess: any, review: any = null) => ({ delta, guess, review });
    expect(dayBulkAnswers([c(-5, "SHARES_OUT"), c(-50, "SHARES_OUT"), c(3, "SHARES_IN"), c(-2, "SELL"), c(-1, "SHARES_OUT", { kind: "IGNORE" })]).map((b) => [b.kind, b.label, b.changes.length])).toEqual([["SELL", "Mark all 2 sold", 2]]);
  });
});
