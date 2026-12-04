import { describe, expect, it } from "vitest";
import { HOUSEHOLD, paidDirectlyOnLine, accountLedger, allLedgersBudget, financePeople, householdContributions, ledgerPeople, inKindContributions, ledgerBudget, ledgerParts, sliceForLedger, txsForLedger, outlookAccounts, schedulesInOtherBudgets } from "./ledger";
import type { BudgetLine } from "./budget";
import { CARD_PAYMENT_CATEGORY, TRANSFER_CATEGORY } from "./categories";

const G = "gennaro";
const C = "cristine";
const accounts = [
  { id: "joint", ownerPersonIds: [] },
  { id: "jointBoth", ownerPersonIds: [G, C] },
  { id: "gCard", ownerPersonIds: [G] },
  { id: "cCard", ownerPersonIds: [C] },
];
const window = { fromIso: "2026-11-01", toIso: "2026-11-30", label: "Nov" };
const TODAY = "2026-11-30";
const tx = (o: Record<string, unknown>) => ({ id: String(Math.random()), status: "POSTED", date: "2026-11-10", ...o }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const line = (o: Partial<BudgetLine>): BudgetLine => ({ id: String(Math.random()), seriesId: String(Math.random()), name: "x", amount: 0, period: "MONTHLY", effectiveFrom: "2026-01-01", ...o });

describe("which ledger", () => {
  it("joint or unowned accounts are the household's; one owner's are theirs", () => {
    expect(accounts.map(accountLedger)).toEqual([HOUSEHOLD, HOUSEHOLD, G, C]);
  });

  it("a transaction can move ledgers, and so can each item", () => {
    expect(ledgerParts(tx({ accountId: "gCard", amount: -50 }), G)).toEqual([{ ledger: G, amount: 50, items: null }]);
    expect(ledgerParts(tx({ accountId: "gCard", amount: -50, ledger: HOUSEHOLD }), G)).toEqual([{ ledger: HOUSEHOLD, amount: 50, items: null }]);
    // $110 Target run: $80 of groceries for the house, $20 of Gennaro's stuff; tax spreads proportionally.
    const target = tx({
      accountId: "gCard",
      amount: -110,
      lineItems: JSON.stringify([
        { name: "groceries", amount: 80, category: "Groceries", ledger: HOUSEHOLD },
        { name: "shirt", amount: 20, category: "Clothing" },
      ]),
    });
    const parts = ledgerParts(target, G);
    expect(parts.map((p) => [p.ledger, Math.round(p.amount * 100) / 100])).toEqual([
      [HOUSEHOLD, 88],
      [G, 22],
    ]);
    const hh = sliceForLedger(target, G, HOUSEHOLD)!;
    expect(hh.amount).toBeCloseTo(-88);
    expect(JSON.parse(hh.lineItems).map((i: { category: string }) => i.category)).toEqual(["Groceries"]);
    expect(sliceForLedger(target, G, C)).toBeNull();
    expect(sliceForLedger(target, G, G)!.amount).toBeCloseTo(-22);
  });

  it("a personal slice without a person is that person's (their paycheck is their income)", () => {
    expect(sliceForLedger(tx({ accountId: "cCard", amount: 3000, category: "Income" }), C, C)!.personId).toBe(C);
    expect(sliceForLedger(tx({ accountId: "joint", amount: 1000, category: "Contribution", personId: G }), HOUSEHOLD, HOUSEHOLD)!.personId).toBe(G);
  });
});

describe("contributions in kind", () => {
  it("household spending on a personal card counts for its owner; personal spending from joint money counts against", () => {
    const m = inKindContributions(
      [
        tx({ accountId: "cCard", amount: -120, category: "Groceries", ledger: HOUSEHOLD }),
        tx({ accountId: "joint", amount: -40, category: "Clothing", ledger: G }),
        tx({ accountId: "gCard", amount: -500, category: CARD_PAYMENT_CATEGORY, ledger: HOUSEHOLD }), // not spending
        tx({ accountId: "cCard", amount: -30, category: "Dining", ledger: HOUSEHOLD, status: "PENDING" }),
        tx({ accountId: "cCard", amount: -30, category: "Dining", ledger: HOUSEHOLD, date: "2026-10-31" }),
        tx({ accountId: "cCard", amount: -60, category: "Coffee" }), // her own
      ],
      accounts,
      window,
    );
    expect(Object.fromEntries(m)).toEqual({ [C]: 120, [G]: -40 });
  });

  it("a refund of household spending to a personal card takes it back", () => {
    const m = inKindContributions(
      [
        tx({ accountId: "cCard", amount: -120, category: "Shopping", ledger: HOUSEHOLD }),
        tx({ accountId: "cCard", amount: 50, category: "Shopping", ledger: HOUSEHOLD }), // returned part of it
        tx({ accountId: "cCard", amount: 2000, category: "Income", ledger: HOUSEHOLD }), // not a refund
      ],
      accounts,
      window,
    );
    expect(Object.fromEntries(m)).toEqual({ [C]: 70 });
  });

  it("householdContributions adds attributed money in to what was paid in kind", () => {
    const m = householdContributions(
      [
        tx({ accountId: "joint", amount: 1000, category: "Contribution", personId: G }),
        tx({ accountId: "cCard", amount: 3000, category: "Income" }), // her paycheck into her own account: not a contribution
        tx({ accountId: "cCard", amount: -120, category: "Groceries", ledger: HOUSEHOLD }),
        tx({ accountId: "joint", amount: -40, category: "Clothing", ledger: G }),
      ],
      accounts,
      window,
    );
    expect(Object.fromEntries(m)).toEqual({ [G]: 960, [C]: 120 });
  });
});

describe("ledger budgets", () => {
  const lines = [
    line({ name: "Gennaro → household", kind: "INCOME", personId: G, amount: 2000 }),
    line({ name: "Cristine → household", kind: "INCOME", personId: C, amount: 2000 }),
    line({ name: "Groceries", categories: ["Groceries"], amount: 800 }),
    line({ name: "Cristine pay", kind: "INCOME", personId: C, amount: 5000, ledger: C }),
    line({ name: "Cristine fun", categories: ["Dining", "Clothing"], amount: 300, ledger: C }),
    line({ name: "Gennaro fun", categories: ["Clothing"], amount: 200, ledger: G }),
  ];
  const txs = [
    tx({ accountId: "joint", amount: 2000, category: "Contribution", personId: G }),
    tx({ accountId: "joint", amount: 1500, category: "Contribution", personId: C }),
    tx({ accountId: "joint", amount: -300, category: "Groceries" }),
    tx({ accountId: "cCard", amount: -120, category: "Groceries", ledger: HOUSEHOLD }),
    tx({ accountId: "cCard", amount: -1500, category: TRANSFER_CATEGORY }), // her side of the contribution
    tx({ accountId: "cCard", amount: 5000, category: "Income" }),
    tx({ accountId: "cCard", amount: -90, category: "Dining" }),
    tx({ accountId: "joint", amount: -40, category: "Clothing", ledger: G }),
  ];

  it("household: only household lines and money; in-kind counts as contribution", () => {
    const v = ledgerBudget(HOUSEHOLD, lines, txs, [], accounts, window, TODAY);
    expect(v.expenseViews.map((e) => [e.line.name, e.spent])).toEqual([["Groceries", 420]]);
    const contrib = Object.fromEntries(v.incomeViews.map((e) => [e.line.personId, e.spent]));
    expect(contrib).toEqual({ [G]: 2000 - 40, [C]: 1500 + 120 });
    expect(Object.fromEntries(v.paidDirectly)).toEqual({ [C]: 120, [G]: -40 });
    // What each contribution is made of, shown under their line.
    expect(Object.fromEntries(v.contributionParts!)).toMatchObject({
      [G]: { transfers: 0, paidDirectly: 0, fromJoint: 40, other: 2000 },
      [C]: { transfers: 0, paidDirectly: 120, fromJoint: 0, other: 1500 },
    });
    expect(v.spentTotal).toBe(420);
  });

  it("personal: their income, their spending, and what went to the household", () => {
    const v = ledgerBudget(C, lines, txs, [], accounts, window, TODAY);
    // Net of what she sent the household ($1,500 transfer + $120 paid directly).
    expect(v.incomeViews.map((e) => [e.line.name, e.spent])).toEqual([["Cristine pay", 5000 - 1620]]);
    expect(v.expenseViews.map((e) => [e.line.name, e.spent])).toEqual([["Cristine fun", 90]]);
    expect(v.spentTotal).toBe(90); // the household groceries and the transfer aren't hers
    expect(v.toHousehold).toMatchObject({ planned: 2000, sent: 1620 });
    expect(v.unallocated).toBe(5000 - 300); // her pay line is planned net of the household already

    const g = ledgerBudget(G, lines, txs, [], accounts, window, TODAY);
    expect(g.expenseViews.map((e) => [e.line.name, e.spent])).toEqual([["Gennaro fun", 40]]);
  });

  it("everything: each line in its own ledger; personal pay is net, so contributions count too", () => {
    const v = allLedgersBudget([G, C], lines, txs, [], accounts, window, TODAY);
    expect(v.incomeViews.map((e) => e.line.name)).toEqual(["Cristine → household", "Gennaro → household", "Cristine pay"]);
    expect(v.expenseViews.map((e) => [e.line.name, e.line.ledger, e.spent])).toEqual([
      ["Groceries", HOUSEHOLD, 420],
      ["Cristine fun", C, 90],
      ["Gennaro fun", G, 40],
    ]);
    expect(v.spentTotal).toBe(420 + 90 + 40);
  });

  it("an account's scheduled bills count in its own ledger", () => {
    const rules = [
      { id: "r1", accountId: "joint", amount: -100, type: "EXPENSE", category: "Groceries", cadence: "MONTHLY", startDate: "2026-11-05", active: true },
      { id: "r2", accountId: "cCard", amount: -15, type: "EXPENSE", category: "Dining", cadence: "MONTHLY", startDate: "2026-11-05", active: true },
    ] as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(ledgerBudget(HOUSEHOLD, lines, txs, rules, accounts, window, TODAY).expenseViews[0].committed).toBe(100);
    expect(ledgerBudget(C, lines, txs, rules, accounts, window, TODAY).expenseViews[0].committed).toBe(15);
  });

  it("txsForLedger keeps only each ledger's share", () => {
    expect(txsForLedger(txs, accounts, G).map((t) => t.amount)).toEqual([-40]);
  });
});

describe("transfers between personal and household accounts", () => {
  it("money moved into a household account is its owner's contribution; money moved back out counts against it", () => {
    const m = inKindContributions(
      [
        // The sync paired both sides as a transfer.
        tx({ accountId: "joint", amount: 2000, type: "TRANSFER", category: TRANSFER_CATEGORY, toAccountId: "gCard" }),
        tx({ accountId: "gCard", amount: -2000, type: "TRANSFER", category: TRANSFER_CATEGORY, toAccountId: "joint" }),
        tx({ accountId: "joint", amount: -300, type: "TRANSFER", category: TRANSFER_CATEGORY, toAccountId: "cCard" }),
        // Between two household accounts: nobody's contribution.
        tx({ accountId: "joint", amount: 500, type: "TRANSFER", category: TRANSFER_CATEGORY, toAccountId: "jointBoth" }),
      ],
      accounts,
      window,
    );
    expect(Object.fromEntries(m)).toEqual({ [G]: 2000, [C]: -300 });
  });

  it("feeds the household contribution lines and the personal 'to the household'", () => {
    const lines = [line({ name: "Gennaro → household", kind: "INCOME", personId: G, amount: 2500 })];
    const txs = [
      tx({ accountId: "joint", amount: 2000, type: "TRANSFER", category: TRANSFER_CATEGORY, toAccountId: "gCard" }),
      tx({ accountId: "gCard", amount: -2000, type: "TRANSFER", category: TRANSFER_CATEGORY, toAccountId: "joint" }),
    ];
    expect(ledgerBudget(HOUSEHOLD, lines, txs, [], accounts, window, TODAY).incomeViews[0].spent).toBe(2000);
    expect(ledgerBudget(G, lines, txs, [], accounts, window, TODAY).toHousehold).toMatchObject({ planned: 2500, sent: 2000 });
  });
});

describe("financePeople", () => {
  const H = ["home-users"];
  const folks = [
    { id: G, name: "Gennaro", cognitoUsername: "g-sub", groups: H },
    { id: C, name: "Cristine", cognitoUsername: "c-sub", groups: H },
    { id: "baby", name: "Baby1", groups: H },
    { id: "kid", name: "Kid", groups: H, showInFinance: true },
    { id: "guest", name: "Guest", cognitoUsername: "x-sub", groups: [] },
    { id: "friend", name: "Friend", showInFinance: true },
    { id: "gone", name: "Gone", cognitoUsername: "o-sub", groups: H, active: false },
  ];
  const ids = (ps: { id: string }[]) => ps.map((p) => p.id);

  it("shows members with a login and members opted in, not a baby, guests or contacts", () => {
    expect(ids(financePeople(folks))).toEqual([G, C, "kid"]);
  });

  it("keeps a household member already referenced by saved data", () => {
    expect(ids(financePeople(folks, ["baby", null, undefined, ""]))).toEqual([G, C, "baby", "kid"]);
  });

  it("never brings back someone outside the household", () => {
    expect(ids(financePeople(folks, ["guest", "friend", "gone"]))).toEqual([G, C, "kid"]);
  });

  it("doesn't give an opted-in kid a personal ledger", () => {
    expect(ids(ledgerPeople(folks))).toEqual([G, C]);
  });
});

describe("outlookAccounts", () => {
  const accounts = [
    { id: "joint", type: "CHECKING", ownerPersonIds: ["g", "c"] },
    { id: "g-check", type: "CHECKING", ownerPersonIds: ["g"] },
    { id: "c-save", type: "SAVINGS", ownerPersonIds: ["c"] },
    { id: "card", type: "CREDIT_CARD", ownerPersonIds: [] },
    { id: "closed", type: "CHECKING", ownerPersonIds: [], active: false },
  ];
  it("household sees every checking account, not savings (a paycheck into a personal checking is still upcoming)", () => {
    expect(outlookAccounts(accounts, "household").map((a) => a.id)).toEqual(["joint", "g-check"]);
    expect(outlookAccounts(accounts, "all").map((a) => a.id)).toEqual(["joint", "g-check"]);
  });
  it("strictly the household's own accounts when asked", () => {
    expect(outlookAccounts(accounts, "household", "checking", true).map((a) => a.id)).toEqual(["joint"]);
  });
  it("checking + savings when asked", () => {
    expect(outlookAccounts(accounts, "household", "savings").map((a) => a.id)).toEqual(["joint", "g-check", "c-save"]);
  });
  it("a person sees their own", () => {
    expect(outlookAccounts(accounts, "g").map((a) => a.id)).toEqual(["g-check"]);
    expect(outlookAccounts(accounts, "c")).toEqual([]);
  });
});

describe("schedulesInOtherBudgets", () => {
  const accountLedgerOf = (id: string) => (id === "g-check" ? "g" : "household");
  const rules = [
    { id: "m", description: "Mortgage", accountId: "g-check", amount: -3650, category: "Mortgage Payment" },
    { id: "m2", description: "Mortgage (flagged)", accountId: "g-check", amount: -3650, category: "Mortgage Payment", ledger: "household" },
    { id: "car", description: "BMW", accountId: "joint", amount: -2000, category: "Car Payment" },
    { id: "ins", description: "Car insurance", accountId: "g-check", amount: -300, category: "Car Insurance: Auto" },
  ];
  it("finds a household bill paid from a personal account, not one flagged or already in", () => {
    expect(schedulesInOtherBudgets(["Mortgage Payment"], "household", rules, accountLedgerOf).map((r) => [r.id, r.countsIn])).toEqual([["m", "g"]]);
    expect(schedulesInOtherBudgets(["Car Payment", "Car Insurance"], "household", rules, accountLedgerOf).map((r) => r.id)).toEqual(["ins"]);
    expect(schedulesInOtherBudgets(["Mortgage Payment"], "all", rules, accountLedgerOf)).toEqual([]);
  });
});

describe("RSUs: personal income, then a contribution when sold into the joint account", () => {
  it("counts the vest in the owner's budget and the Schwab → joint transfer as their contribution", () => {
    const nov = { fromIso: "2026-11-01", toIso: "2026-11-30", label: "Nov" };
    const accounts = [
      { id: "joint", type: "CHECKING", ownerPersonIds: ["g", "c"] },
      { id: "schwab", type: "BROKERAGE", ownerPersonIds: ["g"] },
    ];
    const L = (o: Record<string, unknown>) => ({ id: o.seriesId, name: o.seriesId, kind: "INCOME", period: "MONTHLY", effectiveFrom: "2026-01-01", ...o }) as any;
    const lines = [L({ seriesId: "rsu", personId: "g", ledger: "g", period: "QUARTERLY", amount: 15000, categories: ["Income: RSUs"] }), L({ seriesId: "gen", personId: "g", amount: 10000 })];
    const txs = [
      { id: "vest", accountId: "schwab", date: "2026-11-19", amount: 6200, category: "Income: RSUs", status: "POSTED" },
      { id: "sell-out", accountId: "schwab", toAccountId: "joint", type: "TRANSFER", date: "2026-11-25", amount: -6000, category: "Transfer", status: "POSTED" },
      { id: "sell-in", accountId: "joint", toAccountId: "schwab", type: "TRANSFER", date: "2026-11-25", amount: 6000, category: "Transfer", status: "POSTED" },
    ] as any[];
    const mine = ledgerBudget("g", lines, txs, [], accounts, nov, "2026-11-30");
    expect(mine.incomeViews.find((v) => v.line.seriesId === "rsu")!.spent).toBe(6200);
    expect(mine.toHousehold?.sent).toBe(6000);
    const home = ledgerBudget("household", lines, txs, [], accounts, nov, "2026-11-30");
    expect(home.incomeViews.find((v) => v.line.seriesId === "gen")!.spent).toBe(6000);
  });
});

describe("where pay counts", () => {
  const nov = { fromIso: "2026-11-01", toIso: "2026-11-30", label: "Nov" };
  const accounts = [
    { id: "joint", type: "CHECKING", ownerPersonIds: ["g", "c"] },
    { id: "gchk", type: "CHECKING", ownerPersonIds: ["g"] },
  ];
  const L = (o: Record<string, unknown>) => ({ id: o.seriesId, name: o.seriesId, kind: "INCOME", period: "MONTHLY", effectiveFrom: "2026-01-01", ...o }) as any;
  const lines = [
    L({ seriesId: "salary", personId: "g", ledger: "g", amount: 12000 }),
    L({ seriesId: "contrib", personId: "g", amount: 10000 }),
    L({ seriesId: "keep", kind: "SAVINGS", ledger: "g", amount: 1000 }),
  ];
  const run = (txs: any[]) => ({
    mine: ledgerBudget("g", lines, txs, [], accounts, nov, "2026-11-30"),
    home: ledgerBudget("household", lines, txs, [], accounts, nov, "2026-11-30"),
  });
  const spent = (v: any, id: string) => [...v.incomeViews, ...v.savingsViews].find((x: any) => x.line.seriesId === id)?.spent;

  it("pay into my account is my income; a transfer to joint is my contribution and comes off what I keep", () => {
    const { mine, home } = run([
      { id: "pay", accountId: "gchk", date: "2026-11-14", amount: 12000, category: "Income", status: "POSTED" },
      { id: "out", accountId: "gchk", toAccountId: "joint", type: "TRANSFER", date: "2026-11-15", amount: -10000, category: "Transfers", status: "POSTED" },
      { id: "in", accountId: "joint", toAccountId: "gchk", type: "TRANSFER", date: "2026-11-15", amount: 10000, category: "Transfers", status: "POSTED" },
    ]);
    expect(spent(mine, "salary")).toBe(2000); // net of the $10K that went to joint
    expect(spent(mine, "keep")).toBe(2000);
    expect(spent(home, "contrib")).toBe(10000);
  });

  it("pay straight into joint is the household's (my contribution), not my income, and doesn't come off my keep", () => {
    const { mine, home } = run([{ id: "pay", accountId: "joint", date: "2026-11-14", amount: 10000, category: "Income", personId: "g", status: "POSTED" }]);
    expect(spent(mine, "salary")).toBe(0);
    expect(spent(mine, "keep")).toBe(0);
    expect(spent(home, "contrib")).toBe(10000);
  });

  it("pay in my account set to count in the household is my contribution, even without naming me", () => {
    const { mine, home } = run([{ id: "pay", accountId: "gchk", date: "2026-11-14", amount: 10000, category: "Income", ledger: "household", status: "POSTED" }]);
    expect(spent(mine, "salary")).toBe(0);
    expect(spent(home, "contrib")).toBe(10000);
  });
});

describe("filterLedgerView", () => {
  it("leaves hidden cadences out of what's planned for the household, and out of what's left", async () => {
    const { filterLedgerView } = await import("./ledger");
    const base: any = {
      planned: 12000, received: 0, allocated: 500, savingsPlanned: 0, saved: 0, spentBudgeted: 0, overspend: 0, unallocated: 0,
      incomeViews: [], savingsViews: [], expenseViews: [{ line: { period: "MONTHLY" }, budgeted: 500, spent: 0 }],
      toHousehold: { planned: 26667, sent: 100, byPeriod: { MONTHLY: 10000, QUARTERLY: 16667 } },
    };
    const v = filterLedgerView(base, new Set(["MONTHLY", "ONCE"]));
    expect(v.toHousehold).toEqual({ planned: 10000, sent: 100, byPeriod: { MONTHLY: 10000, QUARTERLY: 16667 } });
    expect(v.unallocated).toBe(-500); // the household plan doesn't come off personal (net) lines
    expect(filterLedgerView(base, new Set(["MONTHLY", "QUARTERLY"])).toHousehold!.planned).toBe(26667);
  });
});

describe("Gennaro's month: $10K to the household, an allowance for himself", () => {
  // Salary $11,677 lands in his account; $8K moves to joint; $2.5K of bills he
  // pays himself but marks Household; $900 of his own spending.
  const lines = [
    line({ name: "Gennaro", kind: "INCOME", personId: G, amount: 10000 }),
    line({ name: "Mortgage", categories: ["Mortgage"], amount: 3600 }),
    line({ name: "Gennaro's", amount: 1000, ledger: G }), // no categories: everything else
    line({ name: "Flying", categories: ["Flying"], amount: 300, ledger: G }),
  ];
  const txs = [
    tx({ accountId: "gCard", amount: 11677, category: "Income: Salary" }),
    tx({ accountId: "gCard", amount: -8000, category: TRANSFER_CATEGORY }),
    tx({ accountId: "joint", amount: 8000, category: "Contribution", personId: G }),
    tx({ accountId: "gCard", amount: -2500, category: "Mortgage", ledger: HOUSEHOLD }),
    tx({ accountId: "gCard", amount: -600, category: "Apparel" }),
    tx({ accountId: "gCard", amount: -300, category: "Dining" }),
    tx({ accountId: "gCard", amount: -120, category: "Flying" }),
  ];

  it("the household counts $10.5K from him (transfer + paid directly)", () => {
    const v = ledgerBudget(HOUSEHOLD, lines, txs, [], accounts, window, TODAY);
    expect(v.incomeViews.map((e) => [e.line.name, e.spent])).toEqual([["Gennaro", 10500]]);
    expect(v.expenseViews.map((e) => [e.line.name, e.spent])).toEqual([["Mortgage", 2500]]);
  });

  it("his everything-else line takes the $900 no other line covers; Flying keeps its own", () => {
    const v = ledgerBudget(G, lines, txs, [], accounts, window, TODAY);
    expect(Object.fromEntries(v.expenseViews.map((e) => [e.line.name, e.spent]))).toEqual({ "Gennaro's": 900, Flying: 120 });
    expect(v.unassigned).toEqual([]);
    expect(v.received).toBe(11677);
    expect(v.toHousehold).toMatchObject({ planned: 10000, sent: 10500 });
    // What the "after the household" card shows: $11,677 − $10,500.
    expect(v.received - v.toHousehold!.sent).toBe(1177);
  });
});

describe("contribution lines count what's tagged, nothing inferred", () => {
  const accounts = [
    { id: "joint", ownerPersonIds: [] },
    { id: "gchk", ownerPersonIds: [G] },
    { id: "schwab", ownerPersonIds: [G] },
  ];
  const lines = [
    line({ seriesId: "h-monthly", name: "Gennaro", kind: "INCOME", personId: G, amount: 10000 }),
    line({ seriesId: "h-rsu", name: "Gennaro's RSUs", kind: "INCOME", personId: G, amount: 10000, period: "QUARTERLY", categories: ["Income: RSUs"] }),
    line({ seriesId: "p-salary", name: "Salary for personal use", kind: "INCOME", personId: G, ledger: G, amount: 1000, categories: ["Income: Salary"] }),
    line({ seriesId: "p-rsu", name: "RSUs", kind: "INCOME", personId: G, ledger: G, amount: 25000, period: "QUARTERLY", categories: ["Income: RSUs"] }),
    line({ seriesId: "flying", name: "Flying", categories: ["Flying"], amount: 900, ledger: G }),
  ];
  const feb = { fromIso: "2027-02-01", toIso: "2027-02-28", label: "Feb" };
  const jan = { fromIso: "2027-01-01", toIso: "2027-01-31", label: "Jan" };
  const txs = [
    // Jan: salary, $10K to joint, untagged.
    tx({ date: "2027-01-15", accountId: "gchk", amount: 11677, category: "Income: Salary" }),
    tx({ date: "2027-01-16", accountId: "gchk", amount: -10000, category: TRANSFER_CATEGORY }),
    tx({ date: "2027-01-16", accountId: "joint", amount: 10000, category: TRANSFER_CATEGORY }),
    // Feb: salary; an RSU sale; $7.5K to joint untagged; $10K from Schwab tagged Income: RSUs; a $2.5K bill paid directly.
    tx({ date: "2027-02-15", accountId: "gchk", amount: 11677, category: "Income: Salary" }),
    tx({ date: "2027-02-18", accountId: "schwab", amount: 50000, category: "Income: RSUs" }),
    tx({ date: "2027-02-19", accountId: "gchk", amount: -7500, category: TRANSFER_CATEGORY }),
    tx({ date: "2027-02-19", accountId: "joint", amount: 7500, category: TRANSFER_CATEGORY }),
    tx({ date: "2027-02-20", accountId: "schwab", amount: -10000, category: TRANSFER_CATEGORY }),
    tx({ date: "2027-02-20", accountId: "joint", amount: 10000, category: "Income: RSUs", personId: G }),
    tx({ date: "2027-02-21", accountId: "gchk", amount: -2500, category: "Mortgage", ledger: HOUSEHOLD }),
    tx({ date: "2027-02-22", accountId: "gchk", amount: -300, category: "Flying" }),
  ];
  const spent = (ledger: string, w: typeof feb) => Object.fromEntries(ledgerBudget(ledger, lines, txs, [], accounts, w, "2027-02-28").incomeViews.map((v) => [v.line.seriesId, Math.round(v.spent)]));

  it("a month with nothing tagged RSU: the RSU line gets nothing, whatever came in", () => {
    expect(spent(HOUSEHOLD, jan)).toEqual({ "h-monthly": 10000, "h-rsu": 0 });
  });

  it("the RSU line counts only the transfer tagged Income: RSUs; the untagged line takes the rest", () => {
    expect(spent(HOUSEHOLD, feb)).toEqual({ "h-monthly": 7500 + 2500, "h-rsu": 10000 });
  });

  it("personal lines lose what the household line with the same tag took", () => {
    // RSUs: $50K − $10K tagged to the household. Salary: nothing went out tagged Salary.
    expect(spent(G, feb)).toEqual({ "p-salary": 11677, "p-rsu": 40000 });
  });
});

describe("a transfer into joint the sync didn't pair", () => {
  it("counts for whoever's account the matching withdrawal left, once", () => {
    const nov = { fromIso: "2026-11-01", toIso: "2026-11-30", label: "Nov" };
    const accounts = [
      { id: "joint", ownerPersonIds: [] },
      { id: "gchk", ownerPersonIds: [G] },
    ];
    const lines = [line({ seriesId: "gen", name: "Gennaro", kind: "INCOME", personId: G, amount: 10000 })];
    const txs = [
      tx({ id: "in1", date: "2026-11-20", accountId: "joint", amount: 5600, category: TRANSFER_CATEGORY }),
      tx({ id: "in2", date: "2026-11-20", accountId: "joint", amount: 150, category: TRANSFER_CATEGORY }),
      tx({ id: "out1", date: "2026-11-19", accountId: "gchk", amount: -5600, category: TRANSFER_CATEGORY }),
      tx({ id: "out2", date: "2026-11-20", accountId: "gchk", amount: -150, category: TRANSFER_CATEGORY }),
      tx({ id: "lonely", date: "2026-11-21", accountId: "joint", amount: 999, category: TRANSFER_CATEGORY }),
    ];
    const v = ledgerBudget(HOUSEHOLD, lines, txs, [], accounts, nov, "2026-11-30");
    expect(v.incomeViews[0].spent).toBe(5750);
    expect(v.contributionParts!.get(G)).toMatchObject({ transfers: 5750 });
  });
});

describe("a linked transfer also tagged Contribution + person by hand", () => {
  it("counts once", () => {
    const nov = { fromIso: "2026-11-01", toIso: "2026-11-30", label: "Nov" };
    const accounts = [{ id: "joint", ownerPersonIds: [] }, { id: "gchk", ownerPersonIds: [G] }];
    const lines = [line({ seriesId: "gen", name: "Gennaro", kind: "INCOME", personId: G, amount: 10000 })];
    const txs = [
      tx({ date: "2026-11-20", accountId: "joint", toAccountId: "gchk", type: "TRANSFER", amount: 5600, category: "Contribution", personId: G }),
      tx({ date: "2026-11-20", accountId: "gchk", toAccountId: "joint", type: "TRANSFER", amount: -5600, category: TRANSFER_CATEGORY }),
    ];
    expect(ledgerBudget(HOUSEHOLD, lines, txs, [], accounts, nov, "2026-11-30").incomeViews[0].spent).toBe(5600);
  });
});

describe("splits without ratios", () => {
  it("an existing pair of lines that would share an amount shows as an issue", async () => {
    const { validateBudgetHistory } = await import("./budget");
    const a = line({ seriesId: "a", name: "Keep A", kind: "SAVINGS", amount: 1 });
    const b = line({ seriesId: "b", name: "Keep B", kind: "SAVINGS", amount: 1 });
    expect(validateBudgetHistory([a, b], "2026-11-15").map((i) => i.kind)).toContain("shared-slot");
  });
});

describe("Gennaro's setup: salary untagged on both sides, RSUs tagged on both", () => {
  it("personal salary is what's left after the untagged sends; RSUs after the tagged one", () => {
    const accounts = [{ id: "joint", ownerPersonIds: [] }, { id: "gchk", ownerPersonIds: [G] }, { id: "schwab", ownerPersonIds: [G] }];
    const lines = [
      line({ seriesId: "h-monthly", name: "Gennaro", kind: "INCOME", personId: G, amount: 10000 }),
      line({ seriesId: "h-rsu", name: "Gennaro's RSUs", kind: "INCOME", personId: G, amount: 10000, period: "QUARTERLY", categories: ["Income: RSUs"] }),
      line({ seriesId: "p-salary", name: "Mine", kind: "INCOME", personId: G, ledger: G, amount: 1000 }),
      line({ seriesId: "p-rsu", name: "RSUs", kind: "INCOME", personId: G, ledger: G, amount: 25000, period: "QUARTERLY", categories: ["Income: RSUs"] }),
    ];
    const feb = { fromIso: "2027-02-01", toIso: "2027-02-28", label: "Feb" };
    const txs = [
      tx({ date: "2027-02-15", accountId: "gchk", amount: 11677, category: "Income: Salary" }),
      tx({ date: "2027-02-18", accountId: "schwab", amount: 50000, category: "Income: RSUs" }),
      tx({ date: "2027-02-19", accountId: "gchk", amount: -7500, category: TRANSFER_CATEGORY }),
      tx({ date: "2027-02-19", accountId: "joint", amount: 7500, category: TRANSFER_CATEGORY }),
      tx({ date: "2027-02-20", accountId: "schwab", amount: -10000, category: TRANSFER_CATEGORY }),
      tx({ date: "2027-02-20", accountId: "joint", amount: 10000, category: "Income: RSUs", personId: G }),
      tx({ date: "2027-02-21", accountId: "gchk", amount: -2500, category: "Mortgage", ledger: HOUSEHOLD }),
    ];
    const mine = ledgerBudget(G, lines, txs, [], accounts, feb, "2027-02-28");
    expect(Object.fromEntries(mine.incomeViews.map((v) => [v.line.seriesId, Math.round(v.spent)]))).toEqual({ "p-salary": 11677 - 10000, "p-rsu": 40000 });
  });
});

describe("funding sources", () => {
  // Lines say which contribution / income line pays for them; what a person
  // pays directly counts on that line when it's theirs, the rest on their default line.
  const gSalary = line({ seriesId: "hh-salary", name: "G salary → household", kind: "INCOME", personId: G, categories: ["Income: Salary"], fundingDefault: true, amount: 1000 });
  const gRsus = line({ seriesId: "hh-rsus", name: "G RSUs → household", kind: "INCOME", personId: G, categories: ["Income: RSUs"], amount: 2000 });
  const myRsus = line({ seriesId: "my-rsus", name: "G RSUs", kind: "INCOME", personId: G, categories: ["Income: RSUs"], amount: 3000, ledger: G });
  const lines = (travelFunding: string) => [
    gSalary,
    gRsus,
    line({ name: "Travel", categories: ["Travel"], fundedBy: travelFunding, amount: 500 }),
    line({ name: "Groceries", categories: ["Groceries"], amount: 800 }),
    line({ name: "G salary", kind: "INCOME", personId: G, categories: ["Income: Salary"], amount: 1000, ledger: G }),
    myRsus,
    line({ name: "RSUs kept", kind: "SAVINGS", fundedBy: "my-rsus", amount: 3000, ledger: G }),
    line({ name: "Cash kept", kind: "SAVINGS", amount: 500, ledger: G }),
  ];
  const txs = [
    tx({ accountId: "gCard", amount: -300, category: "Travel", ledger: HOUSEHOLD }),
    tx({ accountId: "cCard", amount: -40, category: "Travel", ledger: HOUSEHOLD }), // Cristine's: not her line, her default
    tx({ accountId: "gCard", amount: -100, category: "Groceries", ledger: HOUSEHOLD }),
    tx({ accountId: "gCard", amount: -50, category: "Gifts", ledger: HOUSEHOLD }), // no line: default
    tx({ accountId: "joint", amount: 500, category: TRANSFER_CATEGORY, type: "TRANSFER", toAccountId: "gCard" }),
    tx({ accountId: "gCard", amount: -500, category: TRANSFER_CATEGORY, type: "TRANSFER", toAccountId: "joint" }),
    tx({ accountId: "gCard", amount: 2000, category: "Income: Salary" }),
    tx({ accountId: "gCard", amount: 5000, category: "Income: RSUs" }),
    tx({ accountId: "gCard", amount: -200, category: "Clothing" }),
  ];

  it("household: paid directly goes to the contribution line that pays for it, when it's the payer's", () => {
    const v = ledgerBudget(HOUSEHOLD, lines("hh-rsus"), txs, [], accounts, window, TODAY);
    expect(Object.fromEntries(v.incomeViews.map((e) => [e.line.name, e.spent]))).toEqual({ "G RSUs → household": 300, "G salary → household": 650 });
    expect(v.contributionParts!.get(G)!.paidDirectlyBy).toEqual({ "hh-rsus": 300, "": 150 });
    expect(v.contributionParts!.get(C)!.paidDirectlyBy).toEqual({ "": 40 });
  });

  it("a line saved with an income category counts on the payer's line counting it", () => {
    const v = ledgerBudget(HOUSEHOLD, lines("Income: RSUs"), txs, [], accounts, window, TODAY);
    expect(Object.fromEntries(v.incomeViews.map((e) => [e.line.name, e.spent]))).toEqual({ "G RSUs → household": 300, "G salary → household": 650 });
  });

  it("personal: each income loses what it paid for; a Keep line per income keeps what's left of it", () => {
    const v = ledgerBudget(G, lines("hh-rsus"), txs, [], accounts, window, TODAY);
    expect(Object.fromEntries(v.incomeViews.map((e) => [e.line.name, e.spent]))).toEqual({ "G RSUs": 4700, "G salary": 1350 });
    expect(Object.fromEntries(v.savingsViews.map((e) => [e.line.name, e.spent]))).toEqual({ "Cash kept": 1150, "RSUs kept": 4700 });
  });

  it("the paid-directly note under each line shows only its share", () => {
    const by: Array<[string | null, number]> = [["hh-rsus", 300], [null, 150]];
    expect(paidDirectlyOnLine(gRsus, [gSalary, gRsus], by)).toBe(300);
    expect(paidDirectlyOnLine(gSalary, [gSalary, gRsus], by)).toBe(150);
    // The RSU line hidden (Include filter): its share doesn't fall onto the default line.
    expect(paidDirectlyOnLine(gSalary, [gSalary], by)).toBe(150);
  });
});
