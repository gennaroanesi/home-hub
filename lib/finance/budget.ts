// Household budget: versioned buckets of categories, measured against
// posted spending. Ported from gennaroanesi.com (components/finance/budget.ts),
// keeping its SCD resolution, validation, pace and range scaling; the
// funding-source pools (salary/bonus/RSU) become one household pool fed by
// each member's contribution (INCOME lines carry a personId). SAVINGS lines
// plan what moves into a savings account (accountId) each period; that money
// is a transfer, so it never counts as spending.

import { categoryOwnedBy, categoryParts, coveringCategory, effectiveCategory, isExcludedFromBudget, isRefundableCategory, isIncomeCategory } from "./categories";
import { addDays, daysBetween, fmtCurrency, monthEnd, occurrencesBetween, previousDay, type DateRange } from "./dates";
import type { RecurringLike, TxLike } from "./types";

export const BUDGET_KINDS = ["INCOME", "SAVINGS", "EXPENSE"] as const;
export type BudgetKind = (typeof BUDGET_KINDS)[number];

export const BUDGET_PERIODS = ["MONTHLY", "QUARTERLY", "SEMIANNUALLY", "ANNUALLY", "ONCE"] as const;
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

export const BUDGET_PERIOD_LABELS: Record<BudgetPeriod, string> = {
  MONTHLY: "Month",
  QUARTERLY: "Quarter",
  SEMIANNUALLY: "Half year",
  ANNUALLY: "Year",
  ONCE: "One-off",
};

const PERIOD_MONTHS: Record<Exclude<BudgetPeriod, "ONCE">, number> = { MONTHLY: 1, QUARTERLY: 3, SEMIANNUALLY: 6, ANNUALLY: 12 };

/** The fields of a homeFinanceBudget row this module needs. */
export type BudgetLine = {
  id: string;
  seriesId: string;
  name: string;
  /** Set by linesForWindow on a series that starts inside the window: it budgets only from then. */
  budgetFrom?: string | null;
  /**
   * Set by linesForWindow: every version of the series that overlaps the
   * window, so what it budgets adds each version over its own months (Travel
   * $12,500/quarter Jan–Jun then $5,000/quarter = $35,000 for the year), not
   * the shown version times the whole window.
   */
  seriesVersions?: BudgetLine[] | null;
  /**
   * Set by spanLinesFor on a span line whose series has several versions
   * (its funding changed from Jan 1): the whole stretch, first version's
   * start to last version's end. The line's own effectiveFrom / To stay the
   * shown version's, for editing it.
   */
  spanFrom?: string | null;
  spanTo?: string | null;
  kind?: string | null;
  personId?: string | null;
  accountId?: string | null;
  /** SAVINGS: the accounts it measures (savingsAccounts reads this, else accountId). */
  accountIds?: (string | null)[] | null;
  categories?: (string | null)[] | null;
  amount?: number | null;
  period?: string | null;
  rollover?: boolean | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  active?: boolean | null;
  label?: string | null;
  notes?: string | null;
  /** Whose budget: "household" (or null) or a person id (lib/finance/ledger.ts). */
  ledger?: string | null;
  /**
   * Spending / savings line: the income or contribution line (seriesId, same
   * budget) that pays for it. Household spending on it paid from a person's
   * own account counts on that contribution line when it's theirs
   * (ledger.ts `fundingResolver`); a Keep line keeps what's left of it. Lines
   * saved before may hold an income category ("Income: RSUs") instead: the
   * line counting it. null = the default.
   */
  fundedBy?: string | null;
  /** Household contribution line with categories: also takes the person's untagged money (transfers, spending no funded line covers). */
  fundingDefault?: boolean | null;
};

export function budgetKind(line: BudgetLine): BudgetKind {
  return line.kind === "INCOME" || line.kind === "SAVINGS" ? line.kind : "EXPENSE";
}

export function bucketCategories(line: BudgetLine): string[] {
  return (line.categories ?? []).filter((c): c is string => !!c && c.trim() !== "").map((c) => c.trim());
}

// ── Sub-categories ────────────────────────────────────────────────────────────

/**
 * Per-category amounts moved onto the line categories that cover them (a
 * sub-category's spending counts for its parent's line unless a line names
 * it); the rest keep their own name.
 */
export function rollUpCategories(byCategory: Map<string, number>, lineCategories: Iterable<string>): Map<string, number> {
  const cats = [...lineCategories];
  const out = new Map<string, number>();
  for (const [cat, n] of byCategory) {
    const key = coveringCategory(cat, cats) ?? cat;
    out.set(key, (out.get(key) ?? 0) + n);
  }
  return out;
}

// ── Lines for a stretch of dates ──────────────────────────────────────────────

/**
 * A one-off spending line with an end date is one amount for those dates
 * ("$3,000 on Baby: Furniture until the birth"): measured against everything
 * spent between them, with no monthly pacing, and kept out of the period's
 * totals. Without an end date a one-off line belongs to its start's period.
 */
/**
 * What a line measures when it names nothing specific: one person's
 * (untagged) income, one savings account, what's left (Keep), or spending no
 * other line covers. Two lines in force in the same budget with the same slot
 * would have to share one amount, so they aren't allowed (`slotClash`).
 * Null for lines that measure their own categories (and span lines).
 */
export function budgetSlot(line: BudgetLine): { key: string; what: string; accounts?: string[] } | null {
  if (isSpanLine(line)) return null;
  const kind = budgetKind(line);
  const ledger = line.ledger?.trim() || "household";
  // A person's default contribution line: the one without Count only categories, or the one marked default.
  if (kind === "INCOME" && (!bucketCategories(line).length || line.fundingDefault)) return { key: `${ledger}|income|${line.personId ?? ""}`, what: "default income line for this person (no Count only categories, or marked default)" };
  if (kind === "SAVINGS") return savingsAccounts(line).length ? { key: `${ledger}|savings|${savingsAccounts(line).sort().join(",")}`, what: "savings line on these accounts", accounts: savingsAccounts(line) } : { key: `${ledger}|keep|${line.fundedBy?.trim() ?? ""}`, what: line.fundedBy?.trim() ? `Keep line for ${line.fundedBy.trim()}` : "Keep line" };
  if (kind === "EXPENSE" && !bucketCategories(line).length) return { key: `${ledger}|rest`, what: "everything-else spending line" };
  return null;
}

/** Another line in force on `onDate` that `line` would have to share its amount with, if any. */
export function slotClash(line: BudgetLine, lines: BudgetLine[], onDate: string): BudgetLine | null {
  const slot = budgetSlot(line);
  if (!slot) return null;
  const ledger = line.ledger?.trim() || "household";
  return (
    resolveBudgetLines(lines, onDate).find((l) => {
      if (l.seriesId === line.seriesId) return false;
      const other = budgetSlot(l);
      if (!other) return false;
      // Savings lines clash when they share any account (each would count its whole balance).
      if (slot.accounts && other.accounts) return (l.ledger?.trim() || "household") === ledger && other.accounts.some((a) => slot.accounts!.includes(a));
      return other.key === slot.key;
    }) ?? null
  );
}

/** A savings line's accounts: `accountIds`, else the older single `accountId`; [] = a Keep line. */
export function savingsAccounts(line: BudgetLine): string[] {
  const ids = (line.accountIds ?? []).filter((x): x is string => !!x);
  if (ids.length) return [...new Set(ids)];
  return line.accountId ? [line.accountId] : [];
}

/**
 * What each account's balance moved over a window, from its daily snapshots
 * (homeFinanceAccountSnapshot): the last balance on or before the window's
 * end (or today) minus the last one before it starts. An account with no
 * snapshot before the window counts from its first one inside it; one with
 * none at all is left out (measured by its rows instead). Savings
 * lines on accounts are measured this way, so money kept in a brokerage
 * (vests not sold, a sale moved into a fund) counts, and so do market moves.
 */
export function balanceChanges(history: Map<string, Array<{ date: string; balance: number }>>, window: DateRange, todayIso: string): Map<string, number> {
  const out = new Map<string, number>();
  const endIso = window.toIso < todayIso ? window.toIso : todayIso;
  for (const [accountId, rows] of history) {
    // No snapshots at all: leave it to what moved in and out (savedByAccount).
    if (!rows.length) continue;
    const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
    const before = [...sorted].reverse().find((r) => r.date < window.fromIso);
    const end = [...sorted].reverse().find((r) => r.date <= endIso);
    if (!end || end.date < window.fromIso) {
      out.set(accountId, 0);
      continue;
    }
    const start = before ?? sorted.find((r) => r.date >= window.fromIso)!;
    out.set(accountId, Number(end.balance ?? 0) - Number(start.balance ?? 0));
  }
  return out;
}

export function isSpanLine(line: BudgetLine): boolean {
  return (line.period ?? "MONTHLY") === "ONCE" && budgetKind(line) === "EXPENSE" && !!line.effectiveFrom && !!line.effectiveTo;
}

export function spanRange(line: BudgetLine): DateRange {
  const fromIso = line.spanFrom ?? line.effectiveFrom ?? "";
  const toIso = line.spanTo ?? line.effectiveTo ?? "";
  return { fromIso, toIso, label: `${fromIso} – ${toIso}` };
}

/**
 * The span lines overlapping a window, one per series. A series' versions
 * are one stretch with one amount (Baby furniture $3,500 Nov 1 – May 31,
 * paid for by 2026 RSUs until Dec 31 and 2027 RSUs after): spending counts
 * over the whole stretch; the amount, what funds it and the notes are the
 * version in force in the window (raised to $4,000 from Feb: $4,000 from then).
 */
export function spanLinesFor(lines: BudgetLine[], window: DateRange): BudgetLine[] {
  const bySeries = new Map<string, BudgetLine[]>();
  for (const l of lines) {
    if (l.active === false || !isSpanLine(l)) continue;
    const key = l.seriesId || l.id;
    if (!bySeries.has(key)) bySeries.set(key, []);
    bySeries.get(key)!.push(l);
  }
  const out: BudgetLine[] = [];
  for (const versions of bySeries.values()) {
    versions.sort((a, b) => a.effectiveFrom!.localeCompare(b.effectiveFrom!));
    const from = versions[0].effectiveFrom!;
    const to = versions.reduce((m, v) => (v.effectiveTo! > m ? v.effectiveTo! : m), versions[0].effectiveTo!);
    if (from > window.toIso || to < window.fromIso) continue;
    if (versions.length === 1) {
      out.push(versions[0]);
      continue;
    }
    // The version in force in the window: the last one starting by its end.
    const shown = [...versions].reverse().find((v) => v.effectiveFrom! <= window.toIso && v.effectiveTo! >= window.fromIso) ?? [...versions].reverse().find((v) => v.effectiveFrom! <= window.toIso) ?? versions[0];
    out.push({ ...shown, spanFrom: from, spanTo: to });
  }
  return out;
}

/** The transactions a window's budget needs: the window, stretched to cover the span lines shown in it. */
export function budgetTxRange(lines: BudgetLine[], window: DateRange): { fromIso: string; toIso: string } {
  let fromIso = window.fromIso;
  let toIso = window.toIso;
  for (const l of spanLinesFor(lines, window)) {
    const r = spanRange(l);
    if (r.fromIso < fromIso) fromIso = r.fromIso;
    if (r.toIso > toIso) toIso = r.toIso;
  }
  return { fromIso, toIso };
}

// ── SCD resolution ────────────────────────────────────────────────────────────

/** In force on `onDate`: enabled, started, not ended. Null effectiveTo = open-ended. */
export function isInForce(line: BudgetLine, onDate: string): boolean {
  if (line.active === false) return false;
  if (!line.effectiveFrom || line.effectiveFrom > onDate) return false;
  return line.effectiveTo == null || line.effectiveTo >= onDate;
}

/**
 * At most one version per series in force on `onDate`; on overlap the
 * latest effectiveFrom wins, which makes insert-new-then-close-old safe.
 */
export function resolveBudgetLines(lines: BudgetLine[], onDate: string): BudgetLine[] {
  const best = new Map<string, BudgetLine>();
  for (const line of lines) {
    if (!isInForce(line, onDate)) continue;
    const cur = best.get(line.seriesId);
    if (!cur || (line.effectiveFrom ?? "") > (cur.effectiveFrom ?? "")) best.set(line.seriesId, line);
  }
  return [...best.values()];
}

/**
 * The lines a window shows: those in force on its resolution date, plus
 * every series that starts later inside the window (a bonus in March seen
 * from a 2027 view resolved at Jan 1, a line that begins next week). Such a
 * series shows its first version there, budgeting only from its start
 * (`budgetFrom`).
 */
export function linesForWindow(lines: BudgetLine[], window: DateRange, todayIso: string): BudgetLine[] {
  const at = resolutionDate(window, todayIso);
  const out = resolveBudgetLines(lines, at);
  const have = new Set(out.map((l) => l.seriesId));
  const later = new Map<string, BudgetLine>();
  for (const l of lines) {
    const from = l.effectiveFrom ?? "";
    if (l.active === false || have.has(l.seriesId) || !from || from <= at || from > window.toIso) continue;
    const cur = later.get(l.seriesId);
    if (!cur || from < (cur.effectiveFrom ?? "")) later.set(l.seriesId, l);
  }
  const shown = [...out, ...[...later.values()].map((l) => ({ ...l, budgetFrom: l.effectiveFrom }))];
  // Each version over the part of the window it covers (budgetedForRange).
  const versions = new Map<string, BudgetLine[]>();
  for (const l of lines) {
    if (l.active === false || !l.effectiveFrom || l.effectiveFrom > window.toIso || (l.effectiveTo != null && l.effectiveTo < window.fromIso)) continue;
    if (!versions.has(l.seriesId)) versions.set(l.seriesId, []);
    versions.get(l.seriesId)!.push(l);
  }
  return shown.map((l) => {
    const vs = versions.get(l.seriesId) ?? [];
    return vs.length > 1 ? { ...l, seriesVersions: vs } : l;
  });
}

/**
 * The date to resolve a window at: a closed period at its end, the current
 * one at today, a future one at its start.
 */
export function resolutionDate(window: DateRange, todayIso: string): string {
  if (todayIso < window.fromIso) return window.fromIso;
  if (todayIso > window.toIso) return window.toIso;
  return todayIso;
}

// ── Validation ────────────────────────────────────────────────────────────────

export type BudgetHistoryIssue = {
  kind: "overlap" | "multiple-open" | "reversed-range" | "missing-from" | "shared-category" | "shared-slot";
  seriesId: string;
  name: string;
  detail: string;
  lineIds: string[];
};

/** Invariant violations, surfaced on the page (DynamoDB enforces none of them). */
export function validateBudgetHistory(lines: BudgetLine[], onDate?: string): BudgetHistoryIssue[] {
  const issues: BudgetHistoryIssue[] = [];
  const bySeries = new Map<string, BudgetLine[]>();
  for (const l of lines) {
    if (l.active === false) continue;
    if (!bySeries.has(l.seriesId)) bySeries.set(l.seriesId, []);
    bySeries.get(l.seriesId)!.push(l);
  }
  for (const [seriesId, group] of bySeries) {
    const base = { seriesId, name: group[0].name };
    for (const l of group) {
      if (!l.effectiveFrom) issues.push({ ...base, kind: "missing-from", lineIds: [l.id], detail: "no start date, so it never applies" });
      else if (l.effectiveTo != null && l.effectiveTo < l.effectiveFrom)
        issues.push({ ...base, kind: "reversed-range", lineIds: [l.id], detail: `ends ${l.effectiveTo}, before it starts ${l.effectiveFrom}` });
    }
    const open = group.filter((l) => l.effectiveFrom && l.effectiveTo == null);
    if (open.length > 1)
      issues.push({ ...base, kind: "multiple-open", lineIds: open.map((l) => l.id), detail: `${open.length} open-ended versions; only the latest applies` });
    const dated = group
      .filter((l) => l.effectiveFrom && (l.effectiveTo == null || l.effectiveTo >= l.effectiveFrom))
      .sort((a, b) => (a.effectiveFrom ?? "").localeCompare(b.effectiveFrom ?? ""));
    for (let i = 1; i < dated.length; i++) {
      const prev = dated[i - 1];
      const cur = dated[i];
      if (prev.effectiveTo == null || prev.effectiveTo >= (cur.effectiveFrom ?? ""))
        issues.push({ ...base, kind: "overlap", lineIds: [prev.id, cur.id], detail: `${prev.effectiveFrom}→${prev.effectiveTo ?? "open"} overlaps ${cur.effectiveFrom}` });
    }
  }
  if (onDate) {
    const owner = new Map<string, BudgetLine>();
    for (const l of resolveBudgetLines(lines, onDate)) {
      if (budgetKind(l) !== "EXPENSE") continue;
      for (const cat of bucketCategories(l)) {
        const prev = owner.get(cat);
        if (prev && prev.seriesId !== l.seriesId)
          issues.push({ seriesId: l.seriesId, name: l.name, kind: "shared-category", lineIds: [prev.id, l.id], detail: `"${cat}" is also in "${prev.name}", so its spending would count twice` });
        else owner.set(cat, l);
      }
    }
    // Two lines that would have to share one amount (budgetSlot).
    const bySlot = new Map<string, BudgetLine>();
    for (const l of resolveBudgetLines(lines, onDate)) {
      const slot = budgetSlot(l);
      if (!slot) continue;
      const prev = bySlot.get(slot.key);
      if (prev && prev.seriesId !== l.seriesId)
        issues.push({ seriesId: l.seriesId, name: l.name, kind: "shared-slot", lineIds: [prev.id, l.id], detail: `"${l.name}" and "${prev.name}" are both the ${slot.what}, so they'd split one amount. Give one of them Count only categories (or another account), or end one.` });
      else bySlot.set(slot.key, l);
    }
  }
  return issues;
}

/**
 * The two writes that record a change, in the order that fails safely:
 * insert the new version, then close the old one the day before.
 */
export function planBudgetChange(
  current: BudgetLine | null,
  next: Omit<BudgetLine, "id" | "effectiveFrom" | "effectiveTo" | "active">,
  effectiveFrom: string,
): { insert: Omit<BudgetLine, "id">; close: { id: string; effectiveTo: string } | null } {
  return {
    insert: {
      seriesId: next.seriesId,
      name: next.name,
      kind: next.kind ?? "EXPENSE",
      personId: next.personId ?? null,
      accountId: next.accountId ?? null,
      categories: next.categories ?? [],
      amount: next.amount ?? 0,
      period: next.period ?? "MONTHLY",
      rollover: next.rollover ?? false,
      label: next.label ?? null,
      notes: next.notes ?? null,
      ledger: next.ledger ?? null,
      effectiveFrom,
      effectiveTo: null,
      active: true,
    },
    close: current && current.effectiveFrom && current.effectiveFrom < effectiveFrom ? { id: current.id, effectiveTo: previousDay(effectiveFrom) } : null,
  };
}

// Versions that go away are deleted from the table, not switched off (old
// rows switched off by earlier code: `purge_finance_budget_trash`).
export type SeriesWrite =
  | { op: "insert"; row: Omit<BudgetLine, "id"> }
  | { op: "update"; id: string; patch: Partial<Omit<BudgetLine, "id">> }
  | { op: "delete"; id: string };

type LineValues = Omit<BudgetLine, "id" | "effectiveFrom" | "effectiveTo" | "active">;

const valuesOf = (l: BudgetLine): LineValues => ({
  seriesId: l.seriesId,
  name: l.name,
  kind: l.kind ?? "EXPENSE",
  personId: l.personId ?? null,
  accountId: l.accountId ?? null,
  accountIds: l.accountIds ?? null,
  categories: l.categories ?? [],
  amount: l.amount ?? 0,
  period: l.period ?? "MONTHLY",
  rollover: l.rollover ?? false,
  label: l.label ?? null,
  notes: l.notes ?? null,
  ledger: l.ledger ?? null,
  fundedBy: l.fundedBy ?? null,
  fundingDefault: l.fundingDefault ?? null,
});

/** Same budget, ignoring dates and label/notes. */
function sameValues(a: BudgetLine, b: BudgetLine): boolean {
  const key = (l: BudgetLine) =>
    JSON.stringify([budgetKind(l), l.ledger ?? null, l.name, l.personId ?? null, savingsAccounts(l).sort(), bucketCategories(l).sort(), Number(l.amount ?? 0), l.period ?? "MONTHLY", l.fundedBy ?? null, !!l.fundingDefault]);
  return key(a) === key(b);
}

const activeVersions = (versions: BudgetLine[]) =>
  versions.filter((v) => v.active !== false && v.effectiveFrom).sort((a, b) => a.effectiveFrom!.localeCompare(b.effectiveFrom!));

/**
 * Where a change starting on `from` ends when no end is given: with the
 * version in force on `from` (so later versions keep theirs), or the day
 * before the next version when `from` falls in a gap, or open.
 */
export function defaultChangeEnd(versions: BudgetLine[], from: string): string | null {
  const vs = activeVersions(versions);
  const covering = vs.filter((v) => v.effectiveFrom! <= from && (v.effectiveTo == null || v.effectiveTo >= from)).at(-1);
  if (covering) return covering.effectiveTo ?? null;
  const after = vs.find((v) => v.effectiveFrom! > from);
  return after ? previousDay(after.effectiveFrom!) : null;
}

/**
 * The writes that make a series hold `next` from `from` to `to` (null =
 * open-ended) and leave every other day as it was: versions overlapping the
 * range are trimmed, split or switched off. A version with exactly that range
 * is corrected in place. Inserts come first, so a failure part-way leaves
 * the new values in force (on overlap the later start wins).
 */
export function planSeriesChange(versions: BudgetLine[], next: LineValues, from: string, to: string | null): SeriesWrite[] {
  if (to != null && to < from) throw new Error(`ends ${to}, before it starts ${from}`);
  const vs = activeVersions(versions);
  const exact = vs.find((v) => v.effectiveFrom === from && (v.effectiveTo ?? null) === to);
  if (exact) return [{ op: "update", id: exact.id, patch: { ...next } }];

  const inserts: SeriesWrite[] = [{ op: "insert", row: { ...next, effectiveFrom: from, effectiveTo: to, active: true } }];
  const updates: SeriesWrite[] = [];
  const end = (v: BudgetLine) => v.effectiveTo ?? "9999-12-31";
  for (const v of vs) {
    const vFrom = v.effectiveFrom!;
    if (end(v) < from || (to != null && vFrom > to)) continue; // no overlap
    const startsBefore = vFrom < from;
    const endsAfter = to != null && end(v) > to;
    if (startsBefore && endsAfter) {
      // The change sits inside v: keep v before it, and a copy of v after it.
      inserts.push({ op: "insert", row: { ...valuesOf(v), effectiveFrom: addDays(to!, 1), effectiveTo: v.effectiveTo ?? null, active: true } });
      updates.push({ op: "update", id: v.id, patch: { effectiveTo: previousDay(from) } });
    } else if (startsBefore) updates.push({ op: "update", id: v.id, patch: { effectiveTo: previousDay(from) } });
    else if (endsAfter) updates.push({ op: "update", id: v.id, patch: { effectiveFrom: addDays(to!, 1) } });
    else updates.push({ op: "delete", id: v.id }); // wholly replaced
  }
  return [...inserts, ...updates];
}

/**
 * Remove one version. The version before it, when it ran right up to this
 * one, takes over its days again (undoing the change); otherwise those days
 * go back to having no budget.
 */
export function planRemoveVersion(versions: BudgetLine[], id: string): SeriesWrite[] {
  const vs = activeVersions(versions);
  const i = vs.findIndex((v) => v.id === id);
  if (i < 0) throw new Error("No such version");
  const v = vs[i];
  const prev = vs[i - 1];
  const after = vs[i + 1];
  const writes: SeriesWrite[] = [];
  if (prev && prev.effectiveTo === previousDay(v.effectiveFrom!)) {
    // The version after may be the other half of a split of prev: rejoin them.
    const rejoin = after && v.effectiveTo != null && after.effectiveFrom === addDays(v.effectiveTo, 1) && sameValues(prev, after);
    writes.push({ op: "update", id: prev.id, patch: { effectiveTo: rejoin ? after.effectiveTo ?? null : v.effectiveTo ?? null } });
    if (rejoin) writes.push({ op: "delete", id: after.id });
  }
  writes.push({ op: "delete", id: v.id });
  return writes;
}

// ── Scaling a line to a range ─────────────────────────────────────────────────

export function monthsSpanned(range: DateRange): number {
  const [fy, fm] = range.fromIso.split("-").map(Number);
  const [ty, tm] = range.toIso.split("-").map(Number);
  return ty * 12 + tm - (fy * 12 + fm) + 1;
}

export function isMonthAligned(range: DateRange): boolean {
  return range.fromIso.endsWith("-01") && range.toIso === monthEnd(range.toIso);
}

/** Whole months for calendar-aligned ranges; elapsed months otherwise. */
export function monthsInRange(range: DateRange): number {
  if (isMonthAligned(range)) return monthsSpanned(range);
  return (daysBetween(range.fromIso, range.toIso) + 1) / 30.44;
}

const PERIOD_WORD: Record<Exclude<BudgetPeriod, "ONCE" | "MONTHLY">, string> = { QUARTERLY: "a quarter", SEMIANNUALLY: "a half-year", ANNUALLY: "a year" };

/**
 * When a line's amount is spread over a window shorter than its period (a
 * quarterly line in a month, a yearly one in a quarter), says so: "1/3 of
 * $25,000 a quarter". Null when nothing is spread. Same text on web and phone.
 */
export function spreadNote(line: BudgetLine, window: DateRange): string | null {
  const period = (line.period ?? "MONTHLY") as BudgetPeriod;
  if (period === "ONCE" || period === "MONTHLY") return null;
  const per = PERIOD_MONTHS[period];
  const months = monthsInRange(window);
  if (months >= per - 1e-9) return null;
  const amount = fmtCurrency(Math.abs(line.amount ?? 0), { cents: false });
  const whole = Math.round(months);
  if (Math.abs(months - whole) < 1e-9 && whole > 0) {
    const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
    const g = gcd(whole, per);
    return `${whole / g}/${per / g} of ${amount} ${PERIOD_WORD[period]}`;
  }
  return `about ${Math.round((months / per) * 100)}% of ${amount} ${PERIOD_WORD[period]}`;
}

/** A stretch line's part of the window, when it's spread: "$608 of $2,967 left, spread evenly to May 31, 2027". */
export function spanSpreadNote(inWindow: BudgetLineView["inWindow"], fmtDay: (iso: string) => string): string | null {
  if (!inWindow?.spreadTo || inWindow.left == null) return null;
  return `${fmtCurrency(inWindow.budgeted, { cents: false })} of ${fmtCurrency(inWindow.left, { cents: false })} left, spread evenly to ${fmtDay(inWindow.spreadTo)}`;
}

/** What a line budgets for a range. ONCE belongs wholly to the range containing its start. */
export function budgetedForRange(line: BudgetLine, range: DateRange): number {
  // A series that changes inside the range: each version over its own days in it.
  if (line.seriesVersions?.length) {
    return line.seriesVersions.reduce((sum, v) => {
      const fromIso = [range.fromIso, v.effectiveFrom ?? "", line.budgetFrom ?? ""].reduce((a, b) => (b > a ? b : a));
      const toIso = v.effectiveTo && v.effectiveTo < range.toIso ? v.effectiveTo : range.toIso;
      if (fromIso > toIso) return sum;
      return sum + budgetedForRange({ ...v, seriesVersions: null, budgetFrom: null }, { ...range, fromIso, toIso });
    }, 0);
  }
  const amount = Math.abs(line.amount ?? 0);
  const period = (line.period ?? "MONTHLY") as BudgetPeriod;
  if (period === "ONCE") {
    const at = line.effectiveFrom;
    return at && at >= range.fromIso && at <= range.toIso ? amount : 0;
  }
  // A series that starts inside the range budgets only from its start.
  const r = line.budgetFrom && line.budgetFrom > range.fromIso ? { ...range, fromIso: line.budgetFrom } : range;
  return amount * (monthsInRange(r) / PERIOD_MONTHS[period]);
}

export function elapsedFraction(window: DateRange, todayIso: string): number {
  const total = daysBetween(window.fromIso, window.toIso) + 1;
  if (total <= 0) return 1;
  const gone = daysBetween(window.fromIso, todayIso) + 1;
  return Math.min(1, Math.max(0, gone / total));
}

// ── Actuals ───────────────────────────────────────────────────────────────────

function inWindow(tx: TxLike, window: DateRange): boolean {
  const d = tx.date ?? "";
  return d >= window.fromIso && d <= window.toIso;
}

/**
 * Counts against the monthly budget: posted spending in the window, money
 * out and refunds (money in under a spending category, which comes off it),
 * not internal movement or income, and not in a spend group kept out of the
 * budget (`outOfBudget`; other spend groups count under their category).
 */
export function countsTowardBudget(tx: TxLike, window: DateRange): boolean {
  if (tx.status === "PENDING" || tx.outOfBudget || !inWindow(tx, window)) return false;
  return spendParts(tx).length > 0;
}

/** Money in under a spending category: a refund of something bought (categories.ts isRefundableCategory). */
export function isRefund(tx: TxLike): boolean {
  return (tx.amount ?? 0) > 0 && tx.type !== "TRANSFER" && spendParts(tx).length > 0;
}

/**
 * The budgetable pieces of a transaction: one per category (several for an
 * itemized charge, see categoryParts), minus internal movement and income.
 * Money out is positive; a refund (money in under a spending category) is
 * negative, so adding them up nets the refund off that category.
 */
export function spendParts(tx: TxLike): Array<{ category: string; amount: number }> {
  const amt = tx.amount ?? 0;
  if (amt < 0) return categoryParts(tx).filter((p) => !isExcludedFromBudget(p.category) && !isIncomeCategory(p.category));
  if (amt === 0 || tx.type === "TRANSFER") return [];
  return categoryParts(tx)
    .filter((p) => isRefundableCategory(p.category))
    .map((p) => ({ category: p.category, amount: -p.amount }));
}

export function spendByCategory(txs: TxLike[], window: DateRange): Map<string, number> {
  const out = new Map<string, number>();
  for (const tx of txs) {
    if (!countsTowardBudget(tx, window)) continue;
    for (const p of spendParts(tx)) out.set(p.category, (out.get(p.category) ?? 0) + p.amount);
  }
  return out;
}

/**
 * The rows behind a bucket's number, largest first. Same filter as
 * spendByCategory; an itemized charge is listed under each line one of its
 * items counts toward.
 */
/**
 * A spending line with no categories: "everything else", the budget's
 * spending no other line covers (what would otherwise sit under Not
 * budgeted). E.g. a personal allowance of $1,000 for whatever it goes on.
 */
export function isCatchAllLine(line: BudgetLine): boolean {
  return budgetKind(line) === "EXPENSE" && bucketCategories(line).length === 0;
}

/** A catch-all line's transactions: spending with a part no line in `covered` takes. */
export function uncoveredTransactions<T extends TxLike>(txs: T[], window: DateRange, covered: string[]): T[] {
  return txs
    .filter((tx) => countsTowardBudget(tx, window) && spendParts(tx).some((p) => coveringCategory(p.category, covered) == null))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

export function budgetTransactions<T extends TxLike>(txs: T[], window: DateRange, categories: string[], opts: { exact?: boolean; except?: string[] } = {}): T[] {
  return txs
    .filter((tx) => countsTowardBudget(tx, window) && spendParts(tx).some((p) => categoryOwnedBy(p.category, categories, opts)))
    .sort((a, b) => Math.abs(b.amount ?? 0) - Math.abs(a.amount ?? 0));
}

/** All money that left in the window except internal movement, less refunds — the honest "spent". */
export function totalOutflow(txs: TxLike[], window: DateRange): number {
  let sum = 0;
  for (const tx of txs) {
    if (tx.status === "PENDING" || !inWindow(tx, window)) continue;
    if ((tx.amount ?? 0) < 0) {
      for (const p of categoryParts(tx)) if (!isExcludedFromBudget(p.category)) sum += p.amount;
    } else {
      for (const p of spendParts(tx)) sum += p.amount; // refunds, negative
    }
  }
  return sum;
}

/**
 * Money in, by contributor (personId; "" = unattributed). Counts the income
 * categories (Contribution, Income, Interest), not refunds or transfers.
 */
export function receivedByPerson(txs: TxLike[], window: DateRange): Map<string, number> {
  const out = new Map<string, number>();
  for (const tx of txs) {
    if (tx.status === "PENDING" || !inWindow(tx, window) || (tx.amount ?? 0) <= 0) continue;
    // An itemized deposit counts its income items (salary + RSU in one).
    const amt = categoryParts(tx)
      .filter((p) => isIncomeCategory(p.category))
      .reduce((s, p) => s + p.amount, 0);
    if (!amt) continue;
    const key = tx.personId ?? "";
    out.set(key, (out.get(key) ?? 0) + amt);
  }
  return out;
}

/** Per person (personId), money in per income category, wherever it landed. */
export function receivedByPersonCategory(txs: TxLike[], window: DateRange): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const tx of txs) {
    if (tx.status === "PENDING" || !inWindow(tx, window) || (tx.amount ?? 0) <= 0) continue;
    for (const p of categoryParts(tx)) {
      if (!isIncomeCategory(p.category)) continue;
      const pid = tx.personId ?? "";
      if (!out.has(pid)) out.set(pid, new Map());
      const m = out.get(pid)!;
      m.set(p.category, (m.get(p.category) ?? 0) + p.amount);
    }
  }
  return out;
}

/** Money in per income category ("Income: RSU"…), itemized deposits per item. */
export function receivedByCategory(txs: TxLike[], window: DateRange): Map<string, number> {
  const out = new Map<string, number>();
  for (const tx of txs) {
    if (tx.status === "PENDING" || !inWindow(tx, window) || (tx.amount ?? 0) <= 0) continue;
    for (const p of categoryParts(tx)) if (isIncomeCategory(p.category)) out.set(p.category, (out.get(p.category) ?? 0) + p.amount);
  }
  return out;
}

/**
 * What was saved into each account: posted money in minus money out, so a
 * withdrawal undoes a deposit. Interest and other income are earnings, not
 * saving, and don't count.
 */
export function savedByAccount(txs: TxLike[], window: DateRange): Map<string, number> {
  const out = new Map<string, number>();
  for (const tx of txs) {
    if (tx.status === "PENDING" || !inWindow(tx, window)) continue;
    const cat = effectiveCategory(tx);
    if (cat === "Interest" || cat === "Income") continue;
    out.set(tx.accountId, (out.get(tx.accountId) ?? 0) + (tx.amount ?? 0));
  }
  return out;
}

/**
 * Spending already committed by scheduled transactions in the window, per
 * category. Decomposes a line ("Utilities $300: $240 scheduled, $60
 * variable"); never adds to it.
 */
export function committedByCategory(rules: RecurringLike[], window: DateRange): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rules) {
    if (r.active === false) continue;
    const amt = r.amount ?? 0;
    if (!(r.type === "EXPENSE" || amt < 0)) continue;
    const cat = (r.category ?? "").trim();
    if (!cat) continue;
    const n = occurrencesBetween(r, window.fromIso, window.toIso).length;
    if (n > 0) out.set(cat, (out.get(cat) ?? 0) + Math.abs(amt) * n);
  }
  return out;
}

// ── The view ──────────────────────────────────────────────────────────────────

export type BudgetStatus = "under" | "on" | "over";

export type BudgetLineView = {
  line: BudgetLine;
  budgeted: number;
  committed: number;
  variable: number;
  spent: number;
  remaining: number;
  elapsed: number;
  expectedByNow: number;
  /** spent ÷ expectedByNow; 1 = on pace. Null before any time has passed. */
  pace: number | null;
  status: BudgetStatus;
  /** Spend per remaining day that lands exactly on budget. */
  safeDailyRemaining: number;
  /**
   * Span lines only: their part of the shown window, which is what the
   * header totals count. `budgeted` = what's left of the stretch when the
   * window starts (its amount − what it spent before then), `spent` = what
   * it spent inside the window. The line's own budgeted / spent stay the
   * whole stretch's.
   */
  inWindow?: {
    budgeted: number;
    spent: number;
    /** What was left of the stretch when the window started. */
    left?: number;
    /** `budgeted` is `left` spread evenly over the days from the window's start to the stretch's end. */
    spreadTo?: string;
  };
};

/** What the span lines add to a window's totals (BudgetLineView.inWindow). */
export function spanWindowTotals(spans: BudgetLineView[] | undefined): { allocated: number; spent: number; overspend: number } {
  let allocated = 0;
  let spent = 0;
  let overspend = 0;
  for (const v of spans ?? []) {
    if (!v.inWindow) continue;
    allocated += v.inWindow.budgeted;
    spent += v.inWindow.spent;
    overspend += Math.max(0, v.inWindow.spent - v.inWindow.budgeted);
  }
  return { allocated, spent, overspend };
}

const PACE_TOLERANCE = 0.05;

/**
 * One line against the window. For INCOME lines, `spent` is what that
 * member actually contributed; for SAVINGS lines, what was saved into the
 * account. Status is the fact (above/below), not a verdict: over is bad for
 * spending and good for income and savings.
 */
export function computeLineView(
  line: BudgetLine,
  window: DateRange,
  spentByCat: Map<string, number>,
  committedByCat: Map<string, number>,
  receivedByPersonId: Map<string, number>,
  todayIso: string,
  savedByAccountId: Map<string, number> = new Map(),
): BudgetLineView {
  const budgeted = budgetedForRange(line, window);
  const kind = budgetKind(line);
  const cats = bucketCategories(line);
  const sum = (m: Map<string, number>) => cats.reduce((s, c) => s + (m.get(c) ?? 0), 0);
  const spent =
    kind === "INCOME"
      ? receivedByPersonId.get(line.personId ?? "") ?? 0
      : kind === "SAVINGS"
        ? savingsAccounts(line).length
          ? savingsAccounts(line).reduce((sum, a) => sum + (savedByAccountId.get(a) ?? 0), 0)
          : savedByAccountId.get("") ?? 0 // a Keep line: applyKeepLines passes what's kept under ""
        : sum(spentByCat);
  const committed = kind === "EXPENSE" ? sum(committedByCat) : 0;
  const elapsed = elapsedFraction(window, todayIso);
  const expectedByNow = budgeted * elapsed;
  const pace = expectedByNow > 0 ? spent / expectedByNow : null;
  const remaining = budgeted - spent;
  const daysLeft = Math.max(0, daysBetween(todayIso, window.toIso) + 1);
  let status: BudgetStatus = "on";
  if (pace != null) {
    if (pace > 1 + PACE_TOLERANCE) status = "over";
    else if (pace < 1 - PACE_TOLERANCE) status = "under";
  } else if (spent > budgeted) status = "over";
  return {
    line,
    budgeted,
    committed,
    variable: budgeted - committed,
    spent,
    remaining,
    elapsed,
    expectedByNow,
    pace,
    status,
    safeDailyRemaining: remaining > 0 && daysLeft > 0 ? remaining / daysLeft : 0,
  };
}

/**
 * A span line (isSpanLine) over its own dates: everything spent in its
 * categories (and their sub-categories) between them against the one amount.
 * No pace: it's over only once the spending passes the amount.
 */
export function spanLineView(line: BudgetLine, txs: TxLike[], rules: RecurringLike[], todayIso: string, window?: DateRange): BudgetLineView {
  const range = spanRange(line);
  const cats = bucketCategories(line);
  const pick = (m: Map<string, number>) => [...m].reduce((s, [c, n]) => s + (coveringCategory(c, cats) != null ? n : 0), 0);
  const budgeted = Math.abs(line.amount ?? 0);
  const spent = pick(spendByCategory(txs, range));
  // Its part of the window: what's left when the window starts, and what the window spent.
  let inWindow: BudgetLineView["inWindow"];
  if (window) {
    const from = window.fromIso > range.fromIso ? window.fromIso : range.fromIso;
    const to = window.toIso < range.toIso ? window.toIso : range.toIso;
    const before = from > range.fromIso ? pick(spendByCategory(txs, { fromIso: range.fromIso, toIso: addDays(from, -1), label: "" })) : 0;
    const left = Math.max(0, budgeted - before);
    // What's left is spread evenly over the days to the stretch's end, like a
    // quarterly line in a month: the window gets its days' part of it.
    const daysLeft = from <= range.toIso ? daysBetween(from, range.toIso) + 1 : 0;
    const daysIn = from <= to ? daysBetween(from, to) + 1 : 0;
    const part = daysLeft > 0 ? left * (daysIn / daysLeft) : 0;
    inWindow = {
      budgeted: part,
      spent: from <= to ? pick(spendByCategory(txs, { fromIso: from, toIso: to, label: "" })) : 0,
      left,
      ...(daysIn < daysLeft ? { spreadTo: range.toIso } : {}),
    };
  }
  const committed = pick(committedByCategory(rules, range));
  const elapsed = elapsedFraction(range, todayIso);
  const remaining = budgeted - spent;
  const daysLeft = Math.max(0, daysBetween(todayIso < range.fromIso ? range.fromIso : todayIso, range.toIso) + 1);
  return {
    line,
    budgeted,
    committed,
    variable: budgeted - committed,
    spent,
    remaining,
    elapsed,
    expectedByNow: budgeted * elapsed,
    pace: null,
    status: spent > budgeted ? "over" : "under",
    safeDailyRemaining: remaining > 0 && daysLeft > 0 ? remaining / daysLeft : 0,
    inWindow,
  };
}

export type HouseholdBudgetView = {
  window: DateRange;
  /** Planned contributions (INCOME lines). */
  planned: number;
  /** What actually came in, all contributors. */
  received: number;
  /** received, per contributor ("" = unattributed). */
  receivedByPersonId: Map<string, number>;
  /** Sum of EXPENSE lines. */
  allocated: number;
  /** Sum of SAVINGS lines. */
  savingsPlanned: number;
  /** What was saved into the accounts those lines name. */
  saved: number;
  /** Spending counted against EXPENSE lines. */
  spentBudgeted: number;
  /** All money out except internal movement, budgeted or not. */
  spentTotal: number;
  /** Sum of the lines that are over, not netted against the ones under. */
  overspend: number;
  /** planned − allocated − savingsPlanned: negative means more is budgeted than comes in. */
  unallocated: number;
  incomeViews: BudgetLineView[];
  savingsViews: BudgetLineView[];
  expenseViews: BudgetLineView[];
  /** One-off lines for a stretch of dates overlapping the window, each measured over its own dates; not in the totals. */
  spanViews: BudgetLineView[];
  /** Spending in categories no in-force line covers. */
  unassigned: Array<{ category: string; spent: number }>;
  issues: BudgetHistoryIssue[];
};

/**
 * The view with only lines repeating on the given periods (e.g. monthly
 * only, to look at the house's month without the quarterly travel fund or a
 * yearly budget). One-time lines show only in a period their date falls
 * in. Lines are computed on the full budget first, so shares
 * and what counts as unbudgeted don't move; totals are re-added from what's
 * left. `received` becomes what the shown contribution lines got;
 * spentTotal (all money out) and unassigned stay as they were.
 */
export function filterBudgetView(view: HouseholdBudgetView, periods: ReadonlySet<string>): HouseholdBudgetView {
  // A one-time line only belongs to the period its date falls in.
  const keep = (v: BudgetLineView) => {
    const period = v.line.period ?? "MONTHLY";
    return periods.has(period) && (period !== "ONCE" || v.budgeted > 0);
  };
  const incomeViews = view.incomeViews.filter(keep);
  const savingsViews = view.savingsViews.filter(keep);
  const expenseViews = view.expenseViews.filter(keep);
  const sum = (vs: BudgetLineView[], f: (v: BudgetLineView) => number) => vs.reduce((s, v) => s + f(v), 0);
  // Stretches are one-off lines: in the totals only when one-offs are shown.
  const spans = spanWindowTotals(periods.has("ONCE") ? view.spanViews : []);
  const planned = sum(incomeViews, (v) => v.budgeted);
  const allocated = sum(expenseViews, (v) => v.budgeted) + spans.allocated;
  const savingsPlanned = sum(savingsViews, (v) => v.budgeted);
  return {
    ...view,
    planned,
    received: sum(incomeViews, (v) => v.spent),
    allocated,
    savingsPlanned,
    saved: sum(savingsViews, (v) => v.spent),
    spentBudgeted: sum(expenseViews, (v) => v.spent) + spans.spent,
    overspend: sum(expenseViews, (v) => Math.max(0, v.spent - v.budgeted)) + spans.overspend,
    unallocated: planned - allocated - savingsPlanned,
    incomeViews,
    savingsViews,
    expenseViews,
  };
}

/** Everything the budget page and the finance ops need for one window. */
export function householdBudget(
  lines: BudgetLine[],
  txs: TxLike[],
  rules: RecurringLike[],
  window: DateRange,
  todayIso: string,
  /**
   * Contributions that didn't arrive as money in, per person and the
   * contribution line they count on (paid for the household directly,
   * transfers; lib/finance/ledger.ts `inKindByFunding`): a line's seriesId,
   * "" = the person's default line.
   */
  inKind?: Map<string, Map<string, number>>,
  /**
   * A personal view: what the person sent to the household, by what funded
   * it (the household line's income categories; [] = untagged). Income lines
   * are measured net of it (ledger.ts ledgerBudget).
   */
  sentOut?: Array<{ categories: string[]; amount: number }>,
  /** Per account, its balance change over the window (balanceChanges): savings lines on those accounts read it. */
  balanceChange?: Map<string, number>,
): HouseholdBudgetView {
  const inForce = linesForWindow(
    lines.filter((l) => !isSpanLine(l)),
    window,
    todayIso,
  );
  const spans = spanLinesFor(lines, window);
  const lineCats = inForce.filter((l) => budgetKind(l) === "EXPENSE").flatMap(bucketCategories);
  const coveredBySpans = spans.flatMap(bucketCategories);
  const spentByCat = rollUpCategories(spendByCategory(txs, window), lineCats);
  const committed = rollUpCategories(committedByCategory(rules, window), lineCats);
  const received = receivedByPerson(txs, window);
  for (const [person, byTag] of inKind ?? []) received.set(person, (received.get(person) ?? 0) + [...byTag.values()].reduce((s, n) => s + n, 0));
  // Accounts with balance history are measured by it (balanceChanges); the rest by what moved in and out.
  const saved = savedByAccount(txs, window);
  for (const [id, n] of balanceChange ?? []) saved.set(id, n);
  // Several lines can share a person (monthly + a quarterly travel fund) or a
  // savings account. Money isn't tagged to a line, so each gets a share of
  // what came in proportional to what it plans; otherwise every line would
  // count the whole amount.
  const shareOf = (l: BudgetLine, peers: BudgetLine[], total: number) => {
    const planned = peers.reduce((s, p) => s + budgetedForRange(p, window), 0);
    return planned > 0 ? (total * budgetedForRange(l, window)) / planned : total / peers.length;
  };
  // Income lines that name categories measure only money tagged so, from
  // their person ("Income: RSUs": a vest, or in the household a transfer the
  // person tagged as RSU money); the others share what's left of that
  // person's money. Nothing is inferred: untagged money never fills a tagged line.
  const incomeCatLines = inForce.filter((l) => budgetKind(l) === "INCOME" && bucketCategories(l).length > 0);
  const byPersonCat = receivedByPersonCategory(txs, window);
  const catIncomeOf = (l: BudgetLine) =>
    [...(byPersonCat.get(l.personId ?? "") ?? new Map<string, number>()).entries()].filter(([c]) => coveringCategory(c, bucketCategories(l)) != null).reduce((s, [, n]) => s + n, 0);
  // Paid directly for spending a line funds: on that contribution line.
  const directOf = (l: BudgetLine) => inKind?.get(l.personId ?? "")?.get(l.seriesId) ?? 0;
  const takenByPerson = new Map<string, number>();
  for (const l of incomeCatLines) takenByPerson.set(l.personId ?? "", (takenByPerson.get(l.personId ?? "") ?? 0) + catIncomeOf(l) + directOf(l));
  // Personal view: what went to the household comes off the income lines it was funded by.
  const out = sentOut ?? [];
  const overlaps = (a: string[], b: string[]) => a.length > 0 && b.length > 0 && (a.some((c) => coveringCategory(c, b) != null) || b.some((c) => coveringCategory(c, a) != null));
  const outFor = (l: BudgetLine) => out.filter((o) => overlaps(o.categories, bucketCategories(l))).reduce((s, o) => s + o.amount, 0);
  const unmatchedOut = out.filter((o) => !incomeCatLines.some((l) => overlaps(o.categories, bucketCategories(l)))).reduce((s, o) => s + o.amount, 0);
  const views = inForce.map((l) => {
    const kind = budgetKind(l);
    if (kind === "INCOME") {
      const pid = l.personId ?? "";
      // The person's money no tagged line takes (untagged transfers, spending no funded line covers).
      const pool = Math.max(0, (received.get(pid) ?? 0) - (takenByPerson.get(pid) ?? 0) - unmatchedOut);
      if (bucketCategories(l).length) {
        // A default line (marked so, when the person has no untagged line) also takes that.
        const isDefault = !!l.fundingDefault && !inForce.some((p) => budgetKind(p) === "INCOME" && !bucketCategories(p).length && (p.personId ?? "") === pid);
        const got = catIncomeOf(l) + directOf(l) - outFor(l) + (isDefault ? pool : 0);
        return computeLineView(l, window, spentByCat, committed, new Map([[pid, Math.max(0, got)]]), todayIso, saved);
      }
      const peers = inForce.filter((p) => budgetKind(p) === "INCOME" && !bucketCategories(p).length && (p.personId ?? "") === pid);
      const mine = new Map([[pid, shareOf(l, peers, pool)]]);
      return computeLineView(l, window, spentByCat, committed, mine, todayIso, saved);
    }
    if (kind === "SAVINGS") {
      // Lines in force can't share an account (slotClash), so each counts its accounts whole.
      return computeLineView(l, window, spentByCat, committed, received, todayIso, saved);
    }
    if (isCatchAllLine(l)) {
      // Everything no line covers, shared by plan when there are several.
      const peers = inForce.filter((p) => isCatchAllLine(p));
      const REST = "\u0000rest";
      const rest = (m: Map<string, number>) => [...m.entries()].filter(([c]) => coveringCategory(c, coveredBySpans) == null && coveringCategory(c, lineCats) == null).reduce((s, [, n]) => s + n, 0);
      const v = computeLineView({ ...l, categories: [REST] }, window, new Map([[REST, shareOf(l, peers, rest(spentByCat))]]), new Map([[REST, shareOf(l, peers, rest(committed))]]), received, todayIso, saved);
      return { ...v, line: l };
    }
    return computeLineView(l, window, spentByCat, committed, received, todayIso, saved);
  });
  const incomeViews = views.filter((v) => budgetKind(v.line) === "INCOME").sort((a, b) => a.line.name.localeCompare(b.line.name));
  const savingsViews = views.filter((v) => budgetKind(v.line) === "SAVINGS").sort((a, b) => a.line.name.localeCompare(b.line.name));
  const expenseViews = views.filter((v) => budgetKind(v.line) === "EXPENSE").sort((a, b) => b.budgeted - a.budgeted);
  const spanViews = spans.map((l) => spanLineView(l, txs, rules, todayIso, window)).sort((a, b) => b.budgeted - a.budgeted);
  const spanTotals = spanWindowTotals(spanViews);
  const covered = [...lineCats, ...spans.flatMap(bucketCategories)];
  // An "everything else" line takes all of it.
  const hasCatchAll = inForce.some(isCatchAllLine);
  const unassigned = [...spentByCat.entries()]
    .filter(([c]) => !hasCatchAll && coveringCategory(c, covered) == null)
    .map(([category, spent]) => ({ category, spent }))
    .sort((a, b) => b.spent - a.spent);
  const planned = incomeViews.reduce((s, v) => s + v.budgeted, 0);
  // A stretch counts what's left of it when the window starts (spanWindowTotals).
  const allocated = expenseViews.reduce((s, v) => s + v.budgeted, 0) + spanTotals.allocated;
  const savingsPlanned = savingsViews.reduce((s, v) => s + v.budgeted, 0);
  return applyKeepLines({
    window,
    planned,
    received: [...received.values()].reduce((s, n) => s + n, 0),
    receivedByPersonId: received,
    allocated,
    savingsPlanned,
    saved: savingsViews.reduce((s, v) => s + v.spent, 0),
    spentBudgeted: expenseViews.reduce((s, v) => s + v.spent, 0) + spanTotals.spent,
    spentTotal: totalOutflow(txs, window),
    overspend: expenseViews.reduce((s, v) => s + Math.max(0, v.spent - v.budgeted), 0) + spanTotals.overspend,
    unallocated: planned - allocated - savingsPlanned,
    incomeViews,
    savingsViews,
    expenseViews,
    spanViews,
    unassigned,
    issues: validateBudgetHistory(lines, resolutionDate(window, todayIso)),
  }, todayIso);
}

/**
 * "Keep" savings lines (a savings line with no account: RSUs held, cash
 * left in checking) measure what's left in the budget: what came in, minus
 * all money out, minus what went into account-based savings, minus
 * `alsoOut` (a person's money sent to the household). Several share it by
 * what they plan. Safe to run again with a different `alsoOut`.
 */
export function applyKeepLines(view: HouseholdBudgetView, todayIso: string, alsoOut = 0): HouseholdBudgetView {
  const keep = view.savingsViews.filter((v) => !savingsAccounts(v.line).length);
  if (!keep.length) return view;
  const intoAccounts = view.savingsViews.filter((v) => savingsAccounts(v.line).length > 0).reduce((s, v) => s + v.spent, 0);
  const left = view.received - view.spentTotal - intoAccounts - alsoOut;
  // A Keep line funded by an income category keeps what's left of that
  // income: its income lines (already net of what went to the household),
  // minus the spending and account savings lines funded by it. The Keep
  // line without one keeps the rest. One Keep line per source (budgetSlot).
  const tagOf = (l: BudgetLine) => l.fundedBy?.trim() || "";
  // The funding is an income line's seriesId (or, saved before, an income category it counts).
  const fundedLine = (tag: string) => (l: BudgetLine) => l.seriesId === tag || coveringCategory(tag, bucketCategories(l)) != null;
  const leftOf = (tag: string) =>
    view.incomeViews.filter((v) => fundedLine(tag)(v.line)).reduce((s, v) => s + v.spent, 0) -
    view.expenseViews.filter((v) => tagOf(v.line) === tag).reduce((s, v) => s + v.spent, 0) -
    (view.spanViews ?? []).filter((v) => tagOf(v.line) === tag).reduce((s, v) => s + (v.inWindow?.spent ?? 0), 0) -
    view.savingsViews.filter((v) => savingsAccounts(v.line).length > 0 && tagOf(v.line) === tag).reduce((s, v) => s + v.spent, 0);
  const keptBySource = new Map(keep.filter((v) => tagOf(v.line)).map((v) => [v.line.seriesId, leftOf(tagOf(v.line))]));
  const rest = left - [...keptBySource.values()].reduce((s, n) => s + n, 0);
  const unfunded = keep.filter((v) => !tagOf(v.line));
  const none = new Map<string, number>();
  const savingsViews = view.savingsViews.map((v) => {
    if (savingsAccounts(v.line).length) return v;
    const kept = keptBySource.get(v.line.seriesId) ?? (unfunded.length ? rest / unfunded.length : 0);
    return computeLineView(v.line, view.window, none, none, none, todayIso, new Map([["", kept]]));
  });
  return { ...view, savingsViews, saved: savingsViews.reduce((s, v) => s + v.spent, 0) };
}

/** What the lines paid for by one income / contribution line plan and use in the window. */
export type FundingUse = {
  /** What those lines budget for the window (spending, one-off stretches, account savings). */
  planned: number;
  /** What they spent (account savings: what was saved). */
  used: number;
  /** The lines, by name. */
  lines: string[];
};

/**
 * For each income / contribution line, what the lines naming it in "Paid for
 * by" (`fundedBy`) planned and used in the window: spending lines, one-off
 * stretches (their part of the window) and account savings lines. Keep lines
 * are left out: they are what's left. A line counts in full on the one source
 * it names, never shared between sources. An older line naming an income
 * category instead counts only when exactly one income line counts that
 * category. Keyed by the income line's seriesId.
 */
export function fundingUse(view: HouseholdBudgetView): Map<string, FundingUse> {
  const income = view.incomeViews.map((v) => v.line);
  const sourceOf = (l: BudgetLine): string | null => {
    const tag = l.fundedBy?.trim();
    if (!tag) return null;
    if (income.some((i) => i.seriesId === tag)) return tag;
    const byCategory = income.filter((i) => coveringCategory(tag, bucketCategories(i)) != null);
    return byCategory.length === 1 ? byCategory[0].seriesId : null;
  };
  const out = new Map<string, FundingUse>();
  const add = (l: BudgetLine, planned: number, used: number) => {
    const src = sourceOf(l);
    if (!src) return;
    const cur = out.get(src) ?? { planned: 0, used: 0, lines: [] };
    cur.planned += planned;
    cur.used += used;
    if (!cur.lines.includes(l.name)) cur.lines.push(l.name);
    out.set(src, cur);
  };
  for (const v of view.expenseViews) add(v.line, v.budgeted, v.spent);
  for (const v of view.spanViews ?? []) if (v.inWindow) add(v.line, v.inWindow.budgeted, v.inWindow.spent);
  for (const v of view.savingsViews) if (savingsAccounts(v.line).length) add(v.line, v.budgeted, v.spent);
  return out;
}

/** The note under an income / contribution line, the same on web and phone, every budget: "pays for A, B · used $X of $Y planned · $Z left". */
export function fundingUseText(f: { planned: number; used: number; lines: string[] }, received: number): string {
  const left = received - f.used;
  return `pays for ${f.lines.join(", ")} · used ${fmtCurrency(f.used)} of ${fmtCurrency(f.planned, { cents: false })} planned · ${left < 0 ? `${fmtCurrency(-left)} more than came in` : `${fmtCurrency(left)} left`}`;
}

// ── Inventory and seeding ─────────────────────────────────────────────────────

export type BudgetSeries = {
  seriesId: string;
  name: string;
  kind: BudgetKind;
  latest: BudgetLine;
  versions: BudgetLine[];
  liveNow: boolean;
  /** First start, when no version has started yet. */
  startsOn: string | null;
  /** Next staged version, when one is already in force or past. */
  changesOn: string | null;
  endedOn: string | null;
};

/** Every budget series, in force or not (staged for later, or ended). Switched-off versions are left out. */
export function listBudgetSeries(lines: BudgetLine[], todayIso: string): BudgetSeries[] {
  const bySeries = new Map<string, BudgetLine[]>();
  for (const l of lines) {
    if (l.active === false) continue;
    if (!bySeries.has(l.seriesId)) bySeries.set(l.seriesId, []);
    bySeries.get(l.seriesId)!.push(l);
  }
  const out: BudgetSeries[] = [];
  for (const [seriesId, group] of bySeries) {
    const versions = [...group].sort((a, b) => (b.effectiveFrom ?? "").localeCompare(a.effectiveFrom ?? ""));
    const latest = versions[0];
    const started = versions.some((v) => !!v.effectiveFrom && v.effectiveFrom <= todayIso);
    const ended = latest.effectiveTo != null && latest.effectiveTo < todayIso;
    const upcoming = versions.filter((v) => (v.effectiveFrom ?? "") > todayIso).at(-1);
    out.push({
      seriesId,
      name: latest.name ?? "(unnamed)",
      kind: budgetKind(latest),
      latest,
      versions,
      liveNow: versions.some((v) => isInForce(v, todayIso)),
      startsOn: started ? null : upcoming?.effectiveFrom ?? null,
      changesOn: started ? upcoming?.effectiveFrom ?? null : null,
      endedOn: ended ? latest.effectiveTo ?? null : null,
    });
  }
  const order: Record<BudgetKind, number> = { INCOME: 0, SAVINGS: 1, EXPENSE: 2 };
  return out.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
}

export type CategorySeed = { category: string; median: number; min: number; max: number; volatility: number; monthly: number[] };

/** Median monthly spend per category over `months` (YYYY-MM), to pre-fill a budget. */
export function seedFromHistory(txs: TxLike[], months: string[]): CategorySeed[] {
  const byCat = new Map<string, Map<string, number>>();
  for (const tx of txs) {
    if (tx.status === "PENDING" || tx.outOfBudget) continue;
    const m = (tx.date ?? "").slice(0, 7);
    if (!months.includes(m)) continue;
    for (const p of spendParts(tx)) {
      if (!byCat.has(p.category)) byCat.set(p.category, new Map());
      const mm = byCat.get(p.category)!;
      mm.set(m, (mm.get(m) ?? 0) + p.amount);
    }
  }
  const out: CategorySeed[] = [];
  for (const [category, mm] of byCat) {
    const monthly = months.map((m) => mm.get(m) ?? 0);
    const sorted = [...monthly].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    const min = Math.min(...monthly);
    const max = Math.max(...monthly);
    out.push({ category, median, min, max, monthly, volatility: median > 0 ? (max - min) / median : 0 });
  }
  return out.sort((a, b) => b.median - a.median);
}
