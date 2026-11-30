import { describe, expect, it } from "vitest";
import { cashForecast } from "./cash-forecast";

const accounts = [
  { id: "chk", name: "Joint checking", currentBalance: 5000, minBalance: 2000 },
  { id: "sav", name: "Savings", currentBalance: 10000, minBalance: null },
];

describe("cashForecast", () => {
  it("runs the balance through each payment, paychecks before bills on the same day", () => {
    const f = cashForecast(
      accounts,
      [
        { id: "mort", accountId: "chk", amount: -3200, cadence: "MONTHLY", nextDate: "2026-12-01", description: "Mortgage" },
        { id: "pay", accountId: "chk", amount: 4000, type: "INCOME", cadence: "BIWEEKLY", nextDate: "2026-12-04", description: "Salary" },
        { id: "car", accountId: "chk", amount: -900, cadence: "MONTHLY", nextDate: "2026-12-04", description: "Car" },
      ],
      "2026-11-30",
      30,
    );
    expect(f.start).toBe(15000);
    expect(f.buffer).toBe(2000);
    expect(f.rows.map((r) => [r.date, r.description, r.balance, r.accountBalance, r.low])).toEqual([
      ["2026-12-01", "Mortgage", 11800, 1800, true], // checking below its 2,000 minimum
      ["2026-12-04", "Salary", 15800, 5800, false],
      ["2026-12-04", "Car", 14900, 4900, false],
      ["2026-12-18", "Salary", 18900, 8900, false],
    ]);
    expect(f.rows[0]).toMatchObject({ totalLow: false, lowAccount: { name: "Joint checking", balance: 1800, min: 2000 } });
    expect(f.lowest).toEqual({ date: "2026-12-01", balance: 11800 });
    expect(f.end).toBe(18900);
  });

  it("a transfer between two cash accounts moves money without changing the total", () => {
    const f = cashForecast(accounts, [{ id: "t", accountId: "chk", toAccountId: "sav", type: "TRANSFER", amount: 1000, cadence: "MONTHLY", nextDate: "2026-12-10", description: "To savings" }], "2026-11-30");
    expect(f.rows).toMatchObject([{ amount: 0, scheduled: 1000, balance: 15000, accountBalance: 4000, toAccount: "Savings" }]);
  });

  it("a card payment out of checking lowers the total", () => {
    const f = cashForecast(accounts, [{ id: "cc", accountId: "chk", toAccountId: "card", type: "TRANSFER", amount: 1500, cadence: "MONTHLY", nextDate: "2026-12-15", description: "Card" }], "2026-11-30");
    expect(f.rows[0]).toMatchObject({ amount: -1500, balance: 13500, toAccount: null });
  });

  it("counts a payment a few days late as due today, not one long forgotten", () => {
    const f = cashForecast(
      accounts,
      [
        { id: "late", accountId: "chk", amount: -100, cadence: "MONTHLY", nextDate: "2026-11-27", description: "Phone" },
        { id: "stale", accountId: "chk", amount: -50, cadence: "WEEKLY", nextDate: "2026-11-01", endDate: "2026-11-10", description: "Old" },
      ],
      "2026-11-30",
      10,
    );
    expect(f.rows.map((r) => [r.date, r.description, r.overdue])).toEqual([["2026-11-30", "Phone", true]]);
  });
});
