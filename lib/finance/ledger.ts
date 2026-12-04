// Ledgers: whose budget a dollar belongs to. One household ledger plus one
// personal ledger per adult (a household member with a login).
//
// - An account belongs to the household when it has no owner or several
//   (joint), else to its single owner (`accountLedger`).
// - A transaction belongs to its account's ledger unless `ledger` says
//   otherwise; an itemized one can send each item elsewhere (the item's
//   `ledger`, else the transaction's).
// - Each ledger's budget runs the ordinary budget math (budget.ts) over that
//   ledger's slice of every transaction (`sliceForLedger`): the parts that
//   belong to it, with amount and items cut down to match, so nothing in
//   budget.ts needs to know about ledgers.
// - Household spending paid from a personal account is that person's
//   contribution in kind: it counts toward their household contribution
//   line as if they'd moved the money into the joint account. Personal
//   spending paid from household money is the reverse (it lowers what they
//   contributed). `inKindContributions`.
// - The "all" view puts the ledgers side by side: every personal income and
//   every spending and savings line, each measured in its own ledger. The
//   household's contribution lines are money moving between ledgers, so
//   they're left out of it.

import { CONTRIBUTION_CATEGORY, categoryParts, coveringCategory, effectiveCategory, isExcludedFromBudget, isRefundableCategory, parseLineItems, isIncomeCategory, TRANSFER_CATEGORY, type LineItem } from "./categories";
import { applyKeepLines, budgetKind, bucketCategories, filterBudgetView, householdBudget, linesForWindow, receivedByPerson, spanLinesFor, spanWindowTotals, type BudgetLine, type HouseholdBudgetView } from "./budget";
import type { DateRange } from "./dates";
import type { RecurringLike, TxLike } from "./types";
import { isHouseholdMember } from "../household";
import { hasFeature } from "../person-features";

export const HOUSEHOLD = "household";
export const ALL_LEDGERS = "all";

type AccountLike = { id: string; ownerPersonIds?: (string | null)[] | null };
type PersonLike = { id: string; name: string; cognitoUsername?: string | null; groups?: (string | null)[] | null; active?: boolean | null; showInFinance?: boolean | null; features?: (string | null)[] | null };

/** "household", or the single owner's person id. */
export function accountLedger(a: AccountLike | null | undefined): string {
  const owners = (a?.ownerPersonIds ?? []).filter((x): x is string => !!x);
  return owners.length === 1 ? owners[0] : HOUSEHOLD;
}

/**
 * Whether something funded by these accounts (a savings goal) belongs to
 * the ledger: a person's when one of its accounts is theirs, the
 * household's when one is joint or when it's tracked by hand (no accounts);
 * everything for "all".
 */
export function fundedInLedger(accountIds: string[], accounts: AccountLike[], ledger: string): boolean {
  if (ledger === ALL_LEDGERS) return true;
  if (accountIds.length === 0) return ledger === HOUSEHOLD;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return accountIds.some((id) => accountLedger(byId.get(id)) === ledger);
}

export function ledgerOf(tx: { ledger?: string | null }, accountLedgerKey: string): string {
  return tx.ledger?.trim() || accountLedgerKey;
}

/**
 * Whether linking a row to a schedule with its own ledger may set the row's:
 * when the row has none, only repeats its account's (not a choice), or got
 * it from a category rule (a bill is more specific than a merchant rule).
 * Set by hand (or from before ledgerSource) otherwise: kept.
 */
export function canTakeScheduleLedger(tx: { ledger?: string | null; ledgerSource?: string | null }, accountLedgerKey: string): boolean {
  const own = tx.ledger?.trim();
  return !own || own === accountLedgerKey || tx.ledgerSource === "RULE";
}

/**
 * Whether a category rule may set a row's ledger: the same rows a schedule
 * may (never one set by hand or by the row's bill).
 */
export function canTakeRuleLedger(tx: { ledger?: string | null; ledgerSource?: string | null; recurringId?: string | null }, accountLedgerKey: string): boolean {
  if (tx.ledgerSource === "MANUAL" || tx.ledgerSource === "SCHEDULE") return false;
  return canTakeScheduleLedger(tx, accountLedgerKey);
}

/** A schedule's budget: its own ledger (a household bill on a personal card), else its account's. */
export function scheduleLedger(rule: { ledger?: string | null; accountId?: string | null }, accountLedgerOf: (accountId: string) => string | undefined): string {
  return rule.ledger?.trim() || accountLedgerOf(rule.accountId ?? "") || HOUSEHOLD;
}

/**
 * Who finance pickers and lists show (paycheck person, account owners,
 * contributors, filters): household members with the FINANCE feature
 * (lib/person-features.ts: by default those with a login, plus a kid opted in
 * with `showInFinance`, e.g. a 529 / custodial account). Others (a baby) stay out. `keepIds` are people already
 * referenced by saved data (an account's owners, a paycheck's person, a
 * picker's current value): they're kept so nothing saved becomes
 * unselectable or nameless. Personal budgets are `ledgerPeople`, not this.
 */
export function financePeople<P extends Omit<PersonLike, "name">>(people: P[], keepIds: Iterable<string | null | undefined> = []): P[] {
  const keep = new Set<string>();
  for (const id of keepIds) if (id) keep.add(id);
  return people.filter((p) => isHouseholdMember(p) && (hasFeature(p, "FINANCE") || keep.has(p.id)));
}

/** Who gets a personal ledger: household members with a login (they sign in to see it) and the FINANCE feature. */
export function ledgerPeople<P extends PersonLike>(people: P[]): P[] {
  return people.filter((p) => !!p.cognitoUsername && isHouseholdMember(p) && hasFeature(p, "FINANCE"));
}

export function ledgerLabel(key: string | null | undefined, people: PersonLike[]): string {
  if (!key || key === HOUSEHOLD) return "Household";
  if (key === ALL_LEDGERS) return "Everything";
  return people.find((p) => p.id === key)?.name ?? "Someone";
}

/**
 * The transaction cut into ledgers: per ledger, its magnitude and its
 * items (amounts already scaled so they sum to that magnitude, see
 * categoryParts). A plain row is one part in its own ledger.
 */
export function ledgerParts(tx: TxLike & { ledger?: string | null }, accountLedgerKey: string): Array<{ ledger: string; amount: number; items: LineItem[] | null }> {
  const own = ledgerOf(tx, accountLedgerKey);
  const items = parseLineItems(tx);
  const magnitude = Math.abs(tx.amount ?? 0);
  const raw = items ? items.reduce((s, i) => s + i.amount, 0) : 0;
  if (!items || raw <= 0) return [{ ledger: own, amount: magnitude, items: null }];
  const byLedger = new Map<string, LineItem[]>();
  for (const it of items) {
    const key = it.ledger?.trim() || own;
    byLedger.set(key, [...(byLedger.get(key) ?? []), { ...it, amount: (it.amount * magnitude) / raw }]);
  }
  return [...byLedger].map(([ledger, its]) => ({ ledger, amount: its.reduce((s, i) => s + i.amount, 0), items: its }));
}

/**
 * `tx` as seen from one ledger: whole, cut down to the items that belong to
 * it, or null when nothing does. A personal slice with no person on it is
 * that person's (their paycheck counts as their income).
 */
export function sliceForLedger<T extends TxLike & { ledger?: string | null }>(tx: T, accountLedgerKey: string, ledger: string): T | null {
  const parts = ledgerParts(tx, accountLedgerKey);
  const mine = parts.find((p) => p.ledger === ledger);
  if (!mine) return null;
  const withPerson = <X extends T>(x: X): X => (ledger !== HOUSEHOLD && !x.personId ? { ...x, personId: ledger } : x);
  if (parts.length === 1) return withPerson(tx);
  const sign = (tx.amount ?? 0) < 0 ? -1 : 1;
  return withPerson({ ...tx, amount: sign * mine.amount, lineItems: JSON.stringify(mine.items) });
}

/**
 * Money in that names no contributor is its account owner's: a paycheck in
 * Gennaro's checking that he set to count in the household budget is his
 * contribution, not unattributed household money. Joint accounts have no
 * single owner, so their rows keep what they say.
 */
export function withAccountContributor<T extends TxLike>(txs: T[], accounts: AccountLike[]): T[] {
  const byId = new Map(accounts.map((a) => [a.id, accountLedger(a)]));
  return txs.map((t) => {
    if (t.personId || (t.amount ?? 0) <= 0) return t;
    const owner = byId.get(t.accountId);
    return owner && owner !== HOUSEHOLD ? { ...t, personId: owner } : t;
  });
}

export function txsForLedger<T extends TxLike & { ledger?: string | null }>(txs: T[], accounts: AccountLike[], ledger: string): T[] {
  const byId = new Map(accounts.map((a) => [a.id, accountLedger(a)]));
  const out: T[] = [];
  for (const tx of txs) {
    const s = sliceForLedger(tx, byId.get(tx.accountId) ?? HOUSEHOLD, ledger);
    if (s) out.push(s);
  }
  return out;
}

/**
 * Per person, what they contributed to the household other than through a
 * Contribution row: money moved between their own account and a household
 * one (a transfer the sync paired: in counts for them, back out against),
 * plus household spending paid from their own accounts, minus personal
 * spending paid with household money. A refund undoes its share (household
 * spending refunded to a personal account counts against that person). Posted, in the window, not
 * in a spend group kept out of the budget; card payments and other transfers aren't spending.
 */
export function inKindContributions(txs: (TxLike & { ledger?: string | null })[], accounts: AccountLike[], window: DateRange): Map<string, number> {
  const out = new Map<string, number>();
  for (const [person, p] of inKindParts(txs, accounts, window)) out.set(person, p.transfers + p.paidDirectly - p.fromJoint);
  return out;
}

/** What a person's contribution is made of, per person (not counting Contribution rows: see householdContributions). */
export type ContributionParts = {
  /** Moved from their own accounts into household ones (paired transfers, net of any moved back). */
  transfers: number;
  /** Household spending paid from their own accounts (net of refunds). */
  paidDirectly: number;
  /** Their personal spending paid with household money (net of refunds): comes off. */
  fromJoint: number;
  /** paidDirectly by the contribution line it counts on (seriesId, `fundingResolver`): "" = their default line. */
  paidDirectlyBy?: Record<string, number>;
};

/**
 * Transfers between a household account and a person's own account that the
 * sync didn't pair (no `toAccountId`, e.g. one side was stored by an earlier
 * sync): household-side row id → the person. Matched by the opposite amount
 * on a Transfer row in one person's account within 4 days, each row used
 * once. Rows naming a contributor (personId) already count and are skipped.
 */
export function looseTransferOwners(txs: TxLike[], byId: Map<string, string>): Map<string, string> {
  const isTransfer = (t: TxLike) => !t.toAccountId && t.status !== "PENDING" && (t.type === "TRANSFER" || effectiveCategory(t) === TRANSFER_CATEGORY || categoryParts(t).some((p) => p.category === TRANSFER_CATEGORY));
  const home = txs.filter((t) => isTransfer(t) && (byId.get(t.accountId) ?? HOUSEHOLD) === HOUSEHOLD && !t.personId && (t.amount ?? 0) !== 0);
  const personal = txs.filter((t) => isTransfer(t) && (byId.get(t.accountId) ?? HOUSEHOLD) !== HOUSEHOLD);
  const used = new Set<string>();
  const out = new Map<string, string>();
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  for (const h of [...home].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))) {
    const match = personal
      .filter((p) => !used.has(p.id) && Math.abs((p.amount ?? 0) + (h.amount ?? 0)) < 0.005 && days(p.date ?? "", h.date ?? "") <= 4)
      .sort((a, b) => days(a.date ?? "", h.date ?? "") - days(b.date ?? "", h.date ?? ""))[0];
    if (!match) continue;
    used.add(match.id);
    out.set(h.id, byId.get(match.accountId)!);
  }
  return out;
}

/**
 * Which of a person's household contribution lines a piece of household
 * spending they paid directly counts on: the line its spending line names
 * as `fundedBy` (a contribution line's seriesId) when that line is the
 * payer's; for a line saved with an income category instead ("Income:
 * RSUs"), the payer's contribution line counting it. "" = their default line
 * (no spending line covers it, the line names no funding, or the funding
 * line is someone else's). The covering spending line is the most specific
 * in force in the window, one-off (span) lines included.
 */
export function fundingResolver(lines: BudgetLine[], window: DateRange, todayIso: string): (category: string, person: string) => string {
  const home = linesForLedger(lines, HOUSEHOLD);
  const inForce = linesForWindow(home, window, todayIso);
  const spending = [...inForce, ...spanLinesFor(home, window)].filter((l) => budgetKind(l) === "EXPENSE");
  const contributions = inForce.filter((l) => budgetKind(l) === "INCOME");
  const byCat = new Map<string, string>();
  for (const l of spending) for (const c of bucketCategories(l)) byCat.set(c.toLowerCase(), l.fundedBy?.trim() || "");
  return (category, person) => {
    const c = coveringCategory(category.toLowerCase(), byCat.keys());
    const funded = c == null ? "" : byCat.get(c) ?? "";
    if (!funded) return "";
    const line = contributions.find((l) => l.seriesId === funded);
    if (line) return (line.personId ?? "") === person ? funded : "";
    // Saved as an income category: the payer's line counting it.
    return contributions.find((l) => (l.personId ?? "") === person && coveringCategory(funded, bucketCategories(l)) != null)?.seriesId ?? "";
  };
}

/**
 * inKindContributions per person by the contribution line it counts on
 * (seriesId; "" = their default line): household spending they paid
 * directly goes by `fundingResolver`; transfers, personal spending from
 * joint money and unfunded spending are "".
 */
export function inKindByFunding(txs: (TxLike & { ledger?: string | null })[], accounts: AccountLike[], window: DateRange, fundingOf: (category: string, person: string) => string): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const [person, p] of inKindParts(txs, accounts, window, fundingOf)) {
    const m = new Map(Object.entries(p.paidDirectlyBy ?? {}));
    m.set("", (m.get("") ?? 0) + p.transfers - p.fromJoint);
    out.set(person, m);
  }
  return out;
}

/** inKindContributions, by part (the household budget shows them under each person's line). */
export function inKindParts(txs: (TxLike & { ledger?: string | null })[], accounts: AccountLike[], window: DateRange, fundingOf?: (category: string, person: string) => string): Map<string, ContributionParts> {
  const byId = new Map(accounts.map((a) => [a.id, accountLedger(a)]));
  const out = new Map<string, ContributionParts>();
  const at = (k: string) => {
    if (!out.has(k)) out.set(k, { transfers: 0, paidDirectly: 0, fromJoint: 0, paidDirectlyBy: {} });
    return out.get(k)!;
  };
  const loose = looseTransferOwners(txs, byId);
  for (const tx of txs) {
    if (tx.status === "PENDING" || tx.outOfBudget) continue;
    if ((tx.date ?? "") < window.fromIso || (tx.date ?? "") > window.toIso) continue;
    const acct = byId.get(tx.accountId) ?? HOUSEHOLD;
    // A transfer the sync didn't pair, matched here to the other side in a person's account.
    const owner = loose.get(tx.id);
    if (owner) {
      at(owner).transfers += tx.amount ?? 0;
      continue;
    }
    // Transfers are counted on the household side only, so a pair counts once.
    if (tx.toAccountId && (tx.type === "TRANSFER" || effectiveCategory(tx) === TRANSFER_CATEGORY)) {
      // Tagged by hand as a contribution with a person: it already counts as theirs (householdContributions).
      if (tx.personId && (tx.amount ?? 0) > 0 && isIncomeCategory(effectiveCategory(tx))) continue;
      const other = byId.get(tx.toAccountId) ?? HOUSEHOLD;
      if (acct === HOUSEHOLD && other !== HOUSEHOLD) at(other).transfers += tx.amount ?? 0;
      continue;
    }
    const inflow = (tx.amount ?? 0) > 0;
    if (!inflow && (tx.amount ?? 0) === 0) continue;
    if (inflow && tx.type === "TRANSFER") continue;
    for (const part of ledgerParts(tx, acct)) {
      if (part.ledger === acct) continue;
      // Only what the budget counts as spending moves between ledgers; a
      // refund (money in under a spending category) moves it back.
      const sliced = { ...tx, amount: inflow ? part.amount : -part.amount, lineItems: part.items ? JSON.stringify(part.items) : tx.lineItems };
      const parts = categoryParts(sliced).filter((p) => (inflow ? isRefundableCategory(p.category) : !isExcludedFromBudget(p.category) && !isIncomeCategory(p.category)));
      const counted = parts.reduce((s, p) => s + p.amount, 0);
      if (counted <= 0) continue;
      const spend = inflow ? -counted : counted;
      if (part.ledger === HOUSEHOLD && acct !== HOUSEHOLD) {
        const p = at(acct);
        p.paidDirectly += spend;
        // By what pays for it: each category part under its line's funding source.
        for (const c of parts) {
          const tag = fundingOf?.(c.category, acct) ?? "";
          p.paidDirectlyBy![tag] = (p.paidDirectlyBy![tag] ?? 0) + (inflow ? -c.amount : c.amount);
        }
      } else if (acct === HOUSEHOLD && part.ledger !== HOUSEHOLD) at(part.ledger).fromJoint += spend;
    }
  }
  return out;
}

/**
 * Per person, everything the household counts as their contribution in the
 * window: income-category money into household accounts attributed to them
 * (a Contribution row with their personId) plus `inKindContributions`. The
 * same number the household budget's income lines and the Review page show
 * as received, for anything that asks "how much did each of us put in".
 */
export function householdContributions(txs: (TxLike & { ledger?: string | null })[], accounts: AccountLike[], window: DateRange): Map<string, number> {
  const out = receivedByPerson(txsForLedger(txs, accounts, HOUSEHOLD), window);
  for (const [person, amount] of inKindContributions(txs, accounts, window)) out.set(person, (out.get(person) ?? 0) + amount);
  return out;
}

export function linesForLedger(lines: BudgetLine[], ledger: string): BudgetLine[] {
  return lines.filter((l) => (l.ledger?.trim() || HOUSEHOLD) === ledger);
}

export type LedgerBudgetView = HouseholdBudgetView & {
  ledger: string;
  /** Household view: per person, what they paid for the household directly (in-kind, already in `received`). */
  paidDirectly: Map<string, number>;
  /** Household view: per person, what their contribution is made of (`received` = these + Contribution rows). */
  contributionParts?: Map<string, ContributionParts & { other: number }>;
  /**
   * Personal view: what goes to the household: planned (the household's
   * contribution lines for this person) and sent (transfers in + paid
   * directly, as the household counts it).
   */
  toHousehold: { planned: number; sent: number; byPeriod: Record<string, number> } | null;
};

/**
 * The page's cadence filter ("Monthly + One-time") on a ledger view: the
 * lines (filterBudgetView) and, on a personal view, what's planned for the
 * household, which comes from the household's contribution lines and must
 * leave out the same cadences (a quarterly RSU contribution line hidden from
 * the household view isn't planned here either). Personal income lines are
 * already net of the household, so nothing more comes off what's left.
 */
export function filterLedgerView<V extends HouseholdBudgetView & { toHousehold?: LedgerBudgetView["toHousehold"] }>(view: V, periods: ReadonlySet<string>): V {
  const filtered = { ...view, ...filterBudgetView(view, periods) };
  if (!view.toHousehold) return filtered;
  const planned = Object.entries(view.toHousehold.byPeriod).reduce((s, [p, n]) => s + (periods.has(p) ? n : 0), 0);
  return { ...filtered, toHousehold: { ...view.toHousehold, planned } };
}

/**
 * Money in on a household account naming `person` that didn't come from one
 * of their own accounts: pay deposited straight into joint. A transfer from
 * them (paired by the sync, or a Transfer row in their account for the same
 * amount within 4 days) isn't one.
 */
function directDeposits(txs: (TxLike & { ledger?: string | null })[], accounts: AccountLike[], window: DateRange, person: string): TxLike[] {
  const byId = new Map(accounts.map((a) => [a.id, accountLedger(a)]));
  const mineOut = txs.filter((t) => (byId.get(t.accountId) ?? HOUSEHOLD) === person && (t.amount ?? 0) < 0 && (t.type === "TRANSFER" || effectiveCategory(t) === TRANSFER_CATEGORY));
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  const used = new Set<string>();
  return txs.filter((t) => {
    if (t.status === "PENDING" || (t.amount ?? 0) <= 0 || t.personId !== person) return false;
    if ((t.date ?? "") < window.fromIso || (t.date ?? "") > window.toIso) return false;
    if ((byId.get(t.accountId) ?? HOUSEHOLD) !== HOUSEHOLD) return false;
    if (t.toAccountId && byId.get(t.toAccountId) === person) return false;
    const pair = mineOut.find((o) => !used.has(o.id) && Math.abs((o.amount ?? 0) + (t.amount ?? 0)) < 0.005 && days(o.date ?? "", t.date ?? "") <= 4);
    if (pair) {
      used.add(pair.id);
      return false;
    }
    return true;
  });
}

/**
 * One ledger's budget. `txs` are every cash-flow transaction (all accounts);
 * the ledger's slice is taken here.
 *
 * A personal budget is what's the person's after the household: its income
 * lines are planned and measured net of what they sent to the household
 * (`sentOut`): a line naming income categories ("Income: RSUs") loses what
 * the household's lines funded by those categories took, the others share
 * what's left. Plan $1,000 for yourself; it's measured as income minus what
 * went to the household.
 */
export function ledgerBudget(
  ledger: string,
  lines: BudgetLine[],
  txs: (TxLike & { ledger?: string | null })[],
  rules: (RecurringLike & { accountId?: string | null })[],
  accounts: AccountLike[],
  window: DateRange,
  todayIso: string,
  /** Per account, its balance change over the window (budget.ts balanceChanges): savings lines read it. */
  balanceChange?: Map<string, number>,
): LedgerBudgetView {
  const byId = new Map(accounts.map((a) => [a.id, accountLedger(a)]));
  const myRules = rules.filter((r) => scheduleLedger(r, (id) => byId.get(id)) === ledger);
  const inKind = inKindContributions(txs, accounts, window);
  const fundingOf = fundingResolver(lines, window, todayIso);
  const homeTxs = withAccountContributor(txsForLedger(txs, accounts, HOUSEHOLD), accounts);
  const household = householdBudget(linesForLedger(lines, HOUSEHOLD), homeTxs, ledger === HOUSEHOLD ? myRules : [], window, todayIso, inKindByFunding(txs, accounts, window, fundingOf), undefined, balanceChange);
  if (ledger === HOUSEHOLD) {
    const contributionParts = new Map<string, ContributionParts & { other: number }>();
    const parts = inKindParts(txs, accounts, window, fundingOf);
    for (const [person, got] of household.receivedByPersonId) {
      const p = parts.get(person) ?? { transfers: 0, paidDirectly: 0, fromJoint: 0 };
      // Contribution / income rows into joint naming them (a Zelle, pay deposited there).
      contributionParts.set(person, { ...p, other: got - (p.transfers + p.paidDirectly - p.fromJoint) });
    }
    return { ...household, ledger, paidDirectly: inKind, contributionParts, toHousehold: null };
  }

  const mine = household.incomeViews.filter((v) => v.line.personId === ledger);
  const planned = mine.reduce((s, v) => s + v.budgeted, 0);
  const byPeriod: Record<string, number> = {};
  for (const v of mine) byPeriod[v.line.period ?? "MONTHLY"] = (byPeriod[v.line.period ?? "MONTHLY"] ?? 0) + v.budgeted;
  const sent = household.receivedByPersonId.get(ledger) ?? 0;
  // What left their budget for the household, by the tag the household line
  // counted it under ([] = untagged). Pay deposited straight into joint (money
  // in naming them that isn't a transfer from their own accounts) never was in
  // their budget, so it doesn't come off: by its own tag, never by ratio.
  const sentOut = mine.map((v) => ({ categories: bucketCategories(v.line), amount: v.spent }));
  const unlined = sent - sentOut.reduce((s, o) => s + o.amount, 0);
  if (unlined > 0.005) sentOut.push({ categories: [], amount: unlined });
  for (const t of directDeposits(txs, accounts, window, ledger)) {
    for (const p of categoryParts(t)) {
      if (!isIncomeCategory(p.category) || p.category === CONTRIBUTION_CATEGORY) continue;
      const o = sentOut.find((x) => coveringCategory(p.category, x.categories) != null) ?? sentOut.find((x) => !x.categories.length);
      if (o) o.amount = Math.max(0, o.amount - p.amount);
    }
  }
  const view = householdBudget(linesForLedger(lines, ledger), withAccountContributor(txsForLedger(txs, accounts, ledger), accounts), myRules, window, todayIso, undefined, sentOut, balanceChange);
  // What left their budget for the household (transfers into joint, household
  // bills paid from their accounts) isn't theirs to keep; pay that landed in
  // the joint account directly never was in their budget, so it doesn't come off.
  return { ...applyKeepLines(view, todayIso, inKind.get(ledger) ?? 0), ledger, paidDirectly: new Map(), toHousehold: { planned, sent, byPeriod } };
}

/**
 * Every ledger side by side. Lines keep their ledger (`line.ledger`), each
 * measured within it; the household's contribution lines are left out
 * (money between ledgers), so `planned`/`received` are personal income.
 */
export function allLedgersBudget(
  ledgers: string[],
  lines: BudgetLine[],
  txs: (TxLike & { ledger?: string | null })[],
  rules: (RecurringLike & { accountId?: string | null })[],
  accounts: AccountLike[],
  window: DateRange,
  todayIso: string,
  balanceChange?: Map<string, number>,
): LedgerBudgetView {
  const views = [HOUSEHOLD, ...ledgers.filter((l) => l !== HOUSEHOLD)].map((l) => ledgerBudget(l, lines, txs, rules, accounts, window, todayIso, balanceChange));
  const tag = <V extends { line: BudgetLine }>(vs: V[], ledger: string) => vs.map((v) => ({ ...v, line: { ...v.line, ledger } }));
  // Personal income lines are net of what went to the household, so the household's contribution lines count too.
  const incomeViews = views.flatMap((v) => tag(v.incomeViews, v.ledger));
  const savingsViews = views.flatMap((v) => tag(v.savingsViews, v.ledger));
  const expenseViews = views.flatMap((v) => tag(v.expenseViews, v.ledger)).sort((a, b) => b.budgeted - a.budgeted);
  const spanViews = views.flatMap((v) => tag(v.spanViews, v.ledger)).sort((a, b) => b.budgeted - a.budgeted);
  const unassigned = new Map<string, number>();
  for (const v of views) for (const u of v.unassigned) unassigned.set(u.category, (unassigned.get(u.category) ?? 0) + u.spent);
  const sum = <V>(vs: V[], f: (v: V) => number) => vs.reduce((s, v) => s + f(v), 0);
  const planned = sum(incomeViews, (v) => v.budgeted);
  const spans = spanWindowTotals(spanViews);
  const allocated = sum(expenseViews, (v) => v.budgeted) + spans.allocated;
  const savingsPlanned = sum(savingsViews, (v) => v.budgeted);
  return {
    window,
    ledger: ALL_LEDGERS,
    planned,
    received: sum(incomeViews, (v) => v.spent),
    receivedByPersonId: new Map(),
    allocated,
    savingsPlanned,
    saved: sum(savingsViews, (v) => v.spent),
    spentBudgeted: sum(expenseViews, (v) => v.spent) + spans.spent,
    spentTotal: sum(views, (v) => v.spentTotal),
    overspend: sum(expenseViews, (v) => Math.max(0, v.spent - v.budgeted)) + spans.overspend,
    unallocated: planned - allocated - savingsPlanned,
    incomeViews,
    savingsViews,
    expenseViews,
    spanViews,
    unassigned: [...unassigned].map(([category, spent]) => ({ category, spent })).sort((a, b) => b.spent - a.spent),
    issues: views.flatMap((v) => v.issues),
    paidDirectly: new Map(),
    toHousehold: null,
  };
}

/**
 * Which accounts the overview's cash flow counts, chosen on the card
 * itself: "checking" (the default; savings is a reserve, not spending
 * money, so a transfer into it is money leaving) or "savings" (checking +
 * savings + cash).
 */
export const CASH_FLOW_SCOPES = ["checking", "savings"] as const;
export type CashFlowScope = (typeof CASH_FLOW_SCOPES)[number];
export const CASH_FLOW_SCOPE_LABELS: Record<CashFlowScope, string> = { checking: "Checking", savings: "Checking + savings" };

/**
 * The accounts the overview's cash flow (cashForecast) runs through, for
 * the scope chosen on the card. The household (and everyone) view takes
 * every such active account, whoever owns it (a paycheck landing in a
 * personal checking is still the household's money moving); a person's
 * view, only their own.
 */
export function outlookAccounts<T extends AccountLike & { active?: boolean | null; type?: string | null }>(
  accounts: T[],
  ledger: string,
  scope: CashFlowScope = "checking",
  /** Only the ledger's own accounts, the household's too (the home card's Mine / Household / Everyone). */
  strict = false,
): T[] {
  const types = scope === "savings" ? ["CHECKING", "SAVINGS", "CASH"] : ["CHECKING"];
  return accounts.filter(
    (a) => a.active !== false && types.includes(a.type ?? "") && (ledger === ALL_LEDGERS || (ledger === HOUSEHOLD && !strict) || accountLedger(a) === ledger),
  );
}

/**
 * Schedules that would fill a budget line's "Scheduled" column but count in
 * another budget: an expense whose category the line covers, kept out
 * because it belongs to another ledger (usually its account's owner: a
 * household bill paid from a personal account). The fix is the schedule's
 * "Counts in" (its `ledger`); the budget page says so on the line.
 */
export function schedulesInOtherBudgets<R extends { active?: boolean | null; amount?: number | null; type?: string | null; category?: string | null; ledger?: string | null; accountId?: string | null }>(
  lineCategories: string[],
  ledger: string,
  rules: R[],
  accountLedgerOf: (accountId: string) => string | undefined,
): Array<R & { countsIn: string }> {
  if (ledger === ALL_LEDGERS || !lineCategories.length) return [];
  return rules
    .filter((r) => r.active !== false && (r.type === "EXPENSE" || (r.amount ?? 0) < 0) && !!r.category?.trim())
    .filter((r) => coveringCategory(r.category!.trim(), lineCategories) != null)
    .map((r) => ({ ...r, countsIn: scheduleLedger(r, accountLedgerOf) }))
    .filter((r) => r.countsIn !== ledger);
}

type ContributionLineLike = { seriesId?: string; personId?: string | null; categories?: (string | null)[] | null; fundingDefault?: boolean | null };

/**
 * How much of a person's paid-directly spending (by contribution line,
 * `paidDirectlyBy`: a seriesId, "" or null = their default line) lands on one
 * of their household contribution lines. For the "paid directly" note under
 * each line. Pass every line of theirs in force: a line hidden by the
 * Include filter still owns what was paid for it (it never falls back onto
 * the default line).
 */
export function paidDirectlyOnLine(line: ContributionLineLike, personLines: ContributionLineLike[], bySource: Array<[string | null, number]>): number {
  const mine = personLines.filter((l) => (l.personId ?? "") === (line.personId ?? ""));
  const hasCats = (l: ContributionLineLike) => (l.categories ?? []).some(Boolean);
  const fallback = mine.find((l) => !hasCats(l)) ?? mine.find((l) => l.fundingDefault) ?? null;
  let total = 0;
  for (const [source, amount] of bySource) {
    // A source is that line's (even when it isn't shown: the Include filter); "" is the default line's.
    const owner = source ? (mine.find((l) => l.seriesId === source) ?? null) : fallback;
    if (owner === line) total += amount;
  }
  return total;
}
