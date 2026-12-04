import { describe, expect, it } from "vitest";
import { budgetTransactions, budgetTxRange, householdBudget, isSpanLine, type BudgetLine } from "./budget";

const nov = { fromIso: "2026-11-01", toIso: "2026-11-30", label: "Nov" };
const dec = { fromIso: "2026-12-01", toIso: "2026-12-31", label: "Dec" };
const tx = (o: Record<string, unknown>) => ({ id: String(Math.random()), accountId: "a", status: "POSTED", ...o }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const line = (o: Partial<BudgetLine>): BudgetLine => ({ id: String(Math.random()), seriesId: String(Math.random()), name: "x", amount: 0, period: "MONTHLY", effectiveFrom: "2026-01-01", ...o });

describe("sub-categories", () => {
  const txs = [
    tx({ date: "2026-11-05", amount: -300, category: "Baby: Furniture" }),
    tx({ date: "2026-11-06", amount: -50, category: "Baby: Clothing" }),
    tx({ date: "2026-11-07", amount: -20, category: "Baby" }),
    tx({ date: "2026-11-08", amount: -10, category: "Babysitter" }), // not a sub-category
  ];

  it("a line on the parent covers its sub-categories", () => {
    const v = householdBudget([line({ name: "Baby", categories: ["Baby"], amount: 1000 })], txs, [], nov, "2026-11-30");
    expect(v.expenseViews[0].spent).toBe(370);
    expect(v.unassigned).toEqual([{ category: "Babysitter", spent: 10 }]);
    expect(budgetTransactions(txs, nov, ["Baby"]).map((t) => t.amount)).toEqual([-300, -50, -20]);
  });

  it("a line on a sub-category takes it from the parent's line", () => {
    const v = householdBudget(
      [line({ name: "Baby", categories: ["Baby"], amount: 1000 }), line({ name: "Nursery", categories: ["Baby: Furniture"], amount: 500 })],
      txs,
      [],
      nov,
      "2026-11-30",
    );
    expect(Object.fromEntries(v.expenseViews.map((e) => [e.line.name, e.spent]))).toEqual({ Baby: 70, Nursery: 300 });
  });
});

describe("one-off lines for a stretch of dates", () => {
  const furniture = line({ name: "Furniture", categories: ["Baby: Furniture"], amount: 3000, period: "ONCE", effectiveFrom: "2026-11-17", effectiveTo: "2027-05-27" });
  const groceries = line({ name: "Groceries", categories: ["Groceries"], amount: 900 });
  const txs = [
    tx({ date: "2026-11-10", amount: -999, category: "Baby: Furniture" }), // before it starts
    tx({ date: "2026-11-20", amount: -800, category: "Baby: Furniture" }),
    tx({ date: "2026-12-03", amount: -400, category: "Baby: Furniture" }),
    tx({ date: "2026-12-04", amount: -100, category: "Groceries" }),
  ];

  it("is measured over its own dates in any month it overlaps; the month's totals count what was left of it", () => {
    expect(isSpanLine(furniture)).toBe(true);
    const v = householdBudget([furniture, groceries], txs, [], dec, "2026-12-15");
    expect(v.expenseViews.map((e) => e.line.name)).toEqual(["Groceries"]);
    expect(v.spanViews.map((e) => [e.line.name, e.budgeted, e.spent, e.remaining, e.pace, e.status])).toEqual([["Furniture", 3000, 1200, 1800, null, "under"]]);
    // $3,000 − $800 spent before December = $2,200 left, spread evenly over the 178 days to May 27: December's 31.
    expect(v.allocated).toBeCloseTo(900 + (2200 * 31) / 178, 6);
    expect(v.spanViews[0].inWindow).toMatchObject({ left: 2200, spreadTo: "2027-05-27" });
    expect(v.spentBudgeted).toBe(100 + 400);
    // This month's furniture spending is covered, not "not budgeted".
    expect(v.unassigned).toEqual([]);
  });

  it("is over only once spending passes the amount, and not shown outside its dates", () => {
    const v = householdBudget([{ ...furniture, amount: 1000 }], txs, [], dec, "2026-12-15");
    expect(v.spanViews[0].status).toBe("over");
    expect(householdBudget([furniture], txs, [], { fromIso: "2027-06-01", toIso: "2027-06-30", label: "Jun" }, "2027-06-15").spanViews).toEqual([]);
  });

  it("asks for transactions back to the start of the lines shown", () => {
    expect(budgetTxRange([furniture, groceries], dec)).toEqual({ fromIso: "2026-11-17", toIso: "2027-05-27" });
    expect(budgetTxRange([groceries], dec)).toEqual({ fromIso: "2026-12-01", toIso: "2026-12-31" });
  });

  it("a one-off line without an end date still belongs to its month", () => {
    const crib = line({ name: "Crib", categories: ["Baby"], amount: 800, period: "ONCE", effectiveFrom: "2026-11-05" });
    expect(isSpanLine(crib)).toBe(false);
    expect(householdBudget([crib], txs, [], nov, "2026-11-30").expenseViews.map((e) => e.line.name)).toEqual(["Crib"]);
  });
});

describe("a line that changes inside the window", () => {
  it("budgets each version over its own months (the year adds them up)", () => {
    const v = (id: string, amount: number, from: string, to: string | null) => ({ id, seriesId: "travel", name: "Travel", categories: ["Travel"], amount, period: "QUARTERLY", effectiveFrom: from, effectiveTo: to });
    const lines = [v("a", 36000, "2026-01-01", "2026-12-31"), v("b", 12500, "2027-01-01", "2027-06-30"), v("c", 5000, "2027-07-01", null)];
    const at = (fromIso: string, toIso: string) => householdBudget(lines, [], [], { fromIso, toIso, label: "" }, "2026-12-04").expenseViews.map((e) => e.budgeted);
    expect(at("2027-01-01", "2027-12-31")).toEqual([35000]);
    expect(at("2027-01-01", "2027-03-31")).toEqual([12500]);
    expect(at("2027-07-01", "2027-09-30")).toEqual([5000]);
    expect(at("2027-06-01", "2027-06-30")[0]).toBeCloseTo(12500 / 3);
  });
});

describe("a stretch whose funding changes partway", () => {
  // Saved as two versions of one series: Nov–Dec paid by 2026 RSUs, Jan–May by 2027's.
  const v1 = line({ id: "v1", seriesId: "s", name: "Furniture", categories: ["Baby: Furniture"], amount: 3500, period: "ONCE", effectiveFrom: "2026-11-01", effectiveTo: "2026-12-31", fundedBy: "rsu26" });
  const v2 = line({ id: "v2", seriesId: "s", name: "Furniture", categories: ["Baby: Furniture"], amount: 3500, period: "ONCE", effectiveFrom: "2027-01-01", effectiveTo: "2027-05-31", fundedBy: "rsu27" });
  const jan = { fromIso: "2027-01-01", toIso: "2027-01-31", label: "Jan" };
  const txs = [tx({ date: "2026-11-20", amount: -1700, category: "Baby: Furniture" }), tx({ date: "2027-01-10", amount: -300, category: "Baby: Furniture" })];

  it("is one amount over the whole stretch, whichever month is shown", () => {
    for (const w of [dec, jan]) {
      const v = householdBudget([v1, v2], txs, [], w, "2027-01-15");
      expect(v.spanViews).toHaveLength(1);
      expect(v.spanViews[0].budgeted).toBe(3500);
      expect(v.spanViews[0].spent).toBe(2000);
    }
    expect(budgetTxRange([v1, v2], jan)).toEqual({ fromIso: "2026-11-01", toIso: "2027-05-31" });
  });

  it("shows (and edits) the version in force: what pays for it changes with the month", () => {
    expect(householdBudget([v1, v2], txs, [], dec, "2026-12-15").spanViews[0].line).toMatchObject({ id: "v1", fundedBy: "rsu26", effectiveTo: "2026-12-31", spanTo: "2027-05-31" });
    expect(householdBudget([v1, v2], txs, [], jan, "2027-01-15").spanViews[0].line).toMatchObject({ id: "v2", fundedBy: "rsu27", effectiveFrom: "2027-01-01", spanFrom: "2026-11-01" });
  });
});

describe("a stretch in the period's totals", () => {
  // $3,500 Nov 1 – May 31, raised to $4,000 from Feb; $1,700 spent in Nov, $300 in Feb.
  const v1 = line({ id: "v1", seriesId: "s", name: "Furniture", categories: ["Baby: Furniture"], amount: 3500, period: "ONCE", effectiveFrom: "2026-11-01", effectiveTo: "2027-01-31" });
  const v2 = line({ id: "v2", seriesId: "s", name: "Furniture", categories: ["Baby: Furniture"], amount: 4000, period: "ONCE", effectiveFrom: "2027-02-01", effectiveTo: "2027-05-31" });
  const txs = [tx({ date: "2026-11-20", amount: -1700, category: "Baby: Furniture" }), tx({ date: "2027-02-10", amount: -300, category: "Baby: Furniture" })];
  const y2027 = { fromIso: "2027-01-01", toIso: "2027-12-31", label: "2027" };
  const y2026 = { fromIso: "2026-01-01", toIso: "2026-12-31", label: "2026" };

  it("counts what's left of it when the period starts, and what the period spent", () => {
    const y = householdBudget([v1, v2], txs, [], y2027, "2027-02-15");
    expect(y.spanViews[0].budgeted).toBe(4000); // the version in force: raised in Feb
    expect(y.spanViews[0].spent).toBe(2000); // the whole stretch
    expect(y.spanViews[0].inWindow).toEqual({ budgeted: 2300, spent: 300, left: 2300 }); // the year reaches its end: all of it
    expect(y.allocated).toBe(2300);
    expect(y.spentBudgeted).toBe(300);
    const before = householdBudget([v1, v2], txs, [], y2026, "2026-12-15");
    // 2026 has 61 of its 212 days (Nov 1 – May 31).
    expect(before.spanViews[0].inWindow).toMatchObject({ spent: 1700, left: 3500, spreadTo: "2027-05-31" });
    expect(before.allocated).toBeCloseTo((3500 * 61) / 212, 6);
    // January (still $3,500): $1,800 left over the 151 days to May 31, nothing spent.
    const jan = householdBudget([v1, v2], txs, [], { fromIso: "2027-01-01", toIso: "2027-01-31", label: "Jan" }, "2027-01-15").spanViews[0].inWindow!;
    expect(jan.budgeted).toBeCloseTo((1800 * 31) / 151, 6);
    expect(jan).toMatchObject({ spent: 0, left: 1800, spreadTo: "2027-05-31" });
  });
});

describe("savings lines on several accounts, by balance change", () => {
  const nov = { fromIso: "2026-11-01", toIso: "2026-11-30", label: "Nov" };
  const hist = new Map([
    // Brokerage: a vest held (+52k), then 42k moved out, and the price moved.
    ["brk", [{ date: "2026-10-31", balance: 60000 }, { date: "2026-11-17", balance: 112000 }, { date: "2026-11-30", balance: 70500 }]],
    ["sav", [{ date: "2026-10-30", balance: 1000 }, { date: "2026-11-15", balance: 1500 }]],
    ["new", [{ date: "2026-11-10", balance: 200 }, { date: "2026-11-29", balance: 700 }]],
  ]);

  it("is the end balance minus the one before the window, summed over the line's accounts", async () => {
    const { balanceChanges, savingsAccounts } = await import("./budget");
    const ch = balanceChanges(hist, nov, "2026-12-04");
    expect(Object.fromEntries(ch)).toEqual({ brk: 10500, sav: 500, new: 500 });
    // Mid-month: up to today.
    expect(balanceChanges(hist, nov, "2026-11-20").get("brk")).toBe(52000);
    const line = { id: "s", seriesId: "s", name: "Kept", kind: "SAVINGS", amount: 20000, period: "MONTHLY", effectiveFrom: "2026-01-01", accountIds: ["brk", "sav"] } as BudgetLine;
    expect(savingsAccounts(line)).toEqual(["brk", "sav"]);
    const v = householdBudget([line], [], [], nov, "2026-12-04", undefined, undefined, ch);
    expect(v.savingsViews[0].spent).toBe(11000);
    expect(v.saved).toBe(11000);
  });

  it("can't share an account with another savings line in force", async () => {
    const { slotClash } = await import("./budget");
    const a = { id: "a", seriesId: "a", name: "A", kind: "SAVINGS", amount: 1, period: "MONTHLY", effectiveFrom: "2026-01-01", accountIds: ["brk", "sav"] } as BudgetLine;
    const b = { id: "b", seriesId: "b", name: "B", kind: "SAVINGS", amount: 1, period: "MONTHLY", effectiveFrom: "2026-01-01", accountId: "sav" } as BudgetLine;
    const c = { ...b, id: "c", seriesId: "c", accountId: "other" } as BudgetLine;
    expect(slotClash(b, [a], "2026-11-01")?.name).toBe("A");
    expect(slotClash(c, [a], "2026-11-01")).toBeNull();
  });
});

describe("what an income line's funded lines used", () => {
  const v = (l: BudgetLine, budgeted: number, spent: number, extra: Record<string, unknown> = {}) => ({ line: l, budgeted, spent, ...extra });
  const rsus = line({ seriesId: "rsu", name: "RSUs", kind: "INCOME", categories: ["Income: RSUs"] });
  const bonus = line({ seriesId: "bonus", name: "Bonus", kind: "INCOME", categories: ["Income: Bonus"] });
  const salaryG = line({ seriesId: "sg", name: "G salary", kind: "INCOME", categories: ["Income: Salary"] });
  const salaryC = line({ seriesId: "sc", name: "C salary", kind: "INCOME", categories: ["Income: Salary"] });
  const view = {
    incomeViews: [v(rsus, 25000, 20000), v(bonus, 10000, 0), v(salaryG, 1000, 1000), v(salaryC, 1000, 1000)],
    expenseViews: [
      v(line({ name: "Flying", fundedBy: "rsu" }), 9000, 4000),
      v(line({ name: "Shopping", fundedBy: "rsu" }), 6000, 7000),
      v(line({ name: "Software", fundedBy: "bonus" }), 300, 250),
      v(line({ name: "Mortgage", fundedBy: "Income: Salary" }), 3660, 3660), // older form, two lines count it: nobody's
      v(line({ name: "Groceries" }), 900, 800),
    ],
    spanViews: [v(line({ name: "Furniture", fundedBy: "rsu", period: "ONCE" }), 3500, 1700, { inWindow: { budgeted: 1800, spent: 500 } })],
    savingsViews: [
      v(line({ name: "RSUs kept", kind: "SAVINGS", accountIds: ["schwab"], fundedBy: "rsu" }), 11000, 12000),
      v(line({ name: "Keep", kind: "SAVINGS", fundedBy: "rsu" }), 1000, 999), // a Keep line is what's left, not a use
    ],
  } as any; // eslint-disable-line @typescript-eslint/no-explicit-any

  it("sums the spending, stretch and account savings lines naming it, each on its one source", async () => {
    const { fundingUse, fundingUseText } = await import("./budget");
    const uses = fundingUse(view);
    expect(uses.get("rsu")).toEqual({ planned: 9000 + 6000 + 1800 + 11000, used: 4000 + 7000 + 500 + 12000, lines: ["Flying", "Shopping", "Furniture", "RSUs kept"] });
    expect(uses.get("bonus")).toEqual({ planned: 300, used: 250, lines: ["Software"] });
    expect(uses.has("sg")).toBe(false);
    expect(uses.has("sc")).toBe(false);
    expect(fundingUseText(uses.get("bonus")!, 0)).toBe("pays for Software · used $250.00 of $300 planned · $250.00 more than came in");
    // A category tag only one line counts goes to that line.
    const one = fundingUse({ ...view, incomeViews: [v(rsus, 1, 1), v(salaryG, 1, 1)] });
    expect(one.get("sg")?.lines).toEqual(["Mortgage"]);
  });
});

describe("spread notes", () => {
  it("says when a longer line is spread over a shorter period", async () => {
    const { spreadNote, spanSpreadNote } = await import("./budget");
    const jan = { fromIso: "2027-01-01", toIso: "2027-01-31", label: "" };
    const q1 = { fromIso: "2027-01-01", toIso: "2027-03-31", label: "" };
    const h1 = { fromIso: "2027-01-01", toIso: "2027-06-30", label: "" };
    expect(spreadNote(line({ amount: 25000, period: "QUARTERLY" }), jan)).toBe("1/3 of $25,000 a quarter");
    expect(spreadNote(line({ amount: 7000, period: "ANNUALLY" }), q1)).toBe("1/4 of $7,000 a year");
    expect(spreadNote(line({ amount: 7000, period: "ANNUALLY" }), h1)).toBe("1/2 of $7,000 a year");
    expect(spreadNote(line({ amount: 9000, period: "SEMIANNUALLY" }), jan)).toBe("1/6 of $9,000 a half-year");
    expect(spreadNote(line({ amount: 25000, period: "QUARTERLY" }), q1)).toBeNull();
    expect(spreadNote(line({ amount: 900 }), jan)).toBeNull();
    expect(spanSpreadNote({ budgeted: 600, spent: 0, left: 2967, spreadTo: "2027-05-31" }, (d) => d)).toBe("$600 of $2,967 left, spread evenly to 2027-05-31");
    expect(spanSpreadNote({ budgeted: 2300, spent: 0, left: 2300 }, (d) => d)).toBeNull();
  });
});
