import { describe, expect, it } from "vitest";
import { accountsForView, draftProblem, draftToSchedule, draftToScheduleInput, type CashFlowDraft } from "./cash-flow-drafts";
import { cashForecast } from "./cash-forecast";

const accounts = [
  { id: "chk", type: "CHECKING", name: "Checking", currentBalance: 5000 },
  { id: "sav", type: "SAVINGS", name: "Savings", currentBalance: 20000 },
  { id: "brk", type: "BROKERAGE", name: "Schwab", currentBalance: 40000 },
  { id: "card", type: "CREDIT", name: "Amex", currentBalance: -3000 },
  { id: "old", type: "CHECKING", name: "Old", active: false },
];

describe("cash flow views", () => {
  it("checking, + savings, everything owned (never cards), or picked", () => {
    expect(accountsForView(accounts, "checking").map((a) => a.id)).toEqual(["chk"]);
    expect(accountsForView(accounts, "savings").map((a) => a.id)).toEqual(["chk", "sav"]);
    expect(accountsForView(accounts, "everything").map((a) => a.id)).toEqual(["chk", "sav", "brk"]);
    expect(accountsForView(accounts, "custom", ["brk", "card"]).map((a) => a.id)).toEqual(["brk", "card"]);
  });
});

describe("what-if drafts", () => {
  const rsu: CashFlowDraft = { id: "w1", description: "RSU vest", kind: "in", amount: 12000, accountId: "brk", date: "2027-02-15", cadence: "QUARTERLY" };
  const card: CashFlowDraft = { id: "w2", description: "Pay Amex", kind: "transfer", amount: 2500, accountId: "chk", toAccountId: "card", date: "2026-12-10", cadence: "ONCE" };
  it("an RSU vest every quarter grows brokerage over the year", () => {
    const f = cashForecast(accountsForView(accounts, "everything"), [draftToSchedule(rsu)], "2026-11-30", 365);
    expect(f.rows.map((r) => [r.date, r.balance, r.whatIf])).toEqual([
      ["2027-02-15", 77000, true],
      ["2027-05-15", 89000, true],
      ["2027-08-15", 101000, true],
      ["2027-11-15", 113000, true],
    ]);
  });
  it("paying a card from checking is money out of checking", () => {
    const f = cashForecast(accountsForView(accounts, "checking"), [draftToSchedule(card)], "2026-11-30", 30);
    expect(f.rows[0]).toMatchObject({ amount: -2500, balance: 2500, toAccount: null });
  });
  it("saves with a positive amount and the type", () => {
    expect(draftToScheduleInput(card)).toMatchObject({ type: "TRANSFER", amount: 2500, accountId: "chk", toAccountId: "card", cadence: "ONCE", nextDate: "2026-12-10" });
    expect(draftToScheduleInput({ ...card, kind: "out", toAccountId: "card" })).toMatchObject({ type: "EXPENSE", toAccountId: null });
  });
  it("says what's missing", () => {
    expect(draftProblem({ ...card, description: " " })).toBe("Give it a name");
    expect(draftProblem({ ...card, toAccountId: "chk" })).toBe("Pick where it goes");
    expect(draftProblem(card)).toBeNull();
  });
});
