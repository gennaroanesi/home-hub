// The investment review: what each change in shares was (an RSU vest, a
// buy, a sale, shares moved), shared by the ops (lib/ops/finance.ts:
// list_finance_position_changes, review_finance_position_change,
// clear_finance_position_review), the web page (/finance/investment-changes)
// and the phone screen. Changes come from the daily position history
// (lib/finance/holding-history.ts); answers are homeFinancePositionReview rows.
//
// A VEST is income: it adds a money-in row tagged "Income: RSUs" in the
// account for the vest's value, so the budget counts what vested (not only
// what was sold). The sales the detector matched after it, until the
// holding's next shares-in, then stop counting as income ("Investments:
// Sale"): selling vested shares is turning them into cash, not new income.

import type { ExplainedChange, PositionGuess } from "./holding-history";

export const REVIEW_KINDS = ["VEST", "BUY", "SELL", "CONTRIBUTION", "EXCHANGE", "MOVED_IN", "MOVED_OUT", "IGNORE"] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

export const VEST_CATEGORY = "Income: RSUs";
export const SALE_CATEGORY = "Investments: Sale";

export const KIND_LABEL: Record<ReviewKind, string> = {
  VEST: "RSU vest",
  BUY: "Bought",
  SELL: "Sold",
  CONTRIBUTION: "Contribution",
  EXCHANGE: "Fund switch",
  MOVED_IN: "Moved in",
  MOVED_OUT: "Moved out",
  IGNORE: "Ignore",
};

export const GUESS_LABEL: Record<PositionGuess, string> = {
  BUY: "Bought",
  SELL: "Sold",
  REINVEST: "Dividend reinvested",
  CONTRIBUTION: "Contribution",
  EXCHANGE: "Fund switch",
  SHARES_IN: "Shares in, no cash",
  SHARES_OUT: "Shares out, no cash",
};

/** The answers that fit a change: shares in or shares out. */
export function kindsFor(delta: number): ReviewKind[] {
  return delta > 0 ? ["VEST", "BUY", "MOVED_IN", "CONTRIBUTION", "EXCHANGE", "IGNORE"] : ["SELL", "MOVED_OUT", "EXCHANGE", "IGNORE"];
}

export function reviewId(accountId: string, holdingKey: string, date: string): string {
  return `${accountId}|${holdingKey}|${date}`;
}

/** The vest's money-in row: one per change, so confirming again replaces it. */
export function vestTransactionId(accountId: string, holdingKey: string, date: string): string {
  return `vest-${accountId}-${holdingKey.replace(/[^A-Za-z0-9]/g, "")}-${date}`;
}

export type ReviewRow = {
  id: string;
  accountId: string;
  holdingKey: string;
  ticker?: string | null;
  date: string;
  delta: number;
  kind?: ReviewKind | null;
  shares?: number | null;
  price?: number | null;
  value?: number | null;
  transactionId?: string | null;
  retaggedJson?: string | null;
  notes?: string | null;
  reviewedBy?: string | null;
  updatedAt?: string | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * A vest's shares, price and value from what the person gave (any two; the
 * change's shares and the day's price fill the rest). The value is what
 * counts as income: the statement's, when given.
 */
export function vestNumbers(change: Pick<ExplainedChange, "delta" | "price">, given: { shares?: number | null; price?: number | null; value?: number | null }): { shares: number; price: number; value: number } {
  const shares = given.shares ?? Math.abs(change.delta);
  if (!(shares > 0)) throw new Error("Shares must be more than 0");
  let price = given.price ?? null;
  let value = given.value ?? null;
  if (value == null && price == null) price = change.price ?? null;
  if (value == null && price != null) value = shares * price;
  if (price == null && value != null) price = value / shares;
  if (value == null || price == null || !(value > 0)) throw new Error("Give the vest's value or price per share (the day's price isn't known)");
  return { shares, price: Math.round(price * 10000) / 10000, value: r2(value) };
}

export function vestDescription(ticker: string | null | undefined, holdingKey: string, n: { shares: number; price: number }): string {
  const shares = Number.isInteger(n.shares) ? String(n.shares) : n.shares.toFixed(4).replace(/0+$/, "");
  return `RSU vest: ${shares} ${ticker ?? holdingKey} at $${n.price.toFixed(2)}`;
}

/**
 * The sale rows a vest's sales put in the account: cash the detector
 * matched to a SELL of the same holding from the vest's day until that
 * holding's next shares-in, still counted as income ("Income: …").
 */
export function salesAfterVest(changes: ExplainedChange[], vest: Pick<ExplainedChange, "accountId" | "holdingKey" | "toDate">) {
  const same = changes.filter((c) => c.accountId === vest.accountId && c.holdingKey === vest.holdingKey && c.toDate >= vest.toDate);
  const nextIn = same.filter((c) => c.toDate > vest.toDate && c.delta > 0 && c.guess !== "BUY").map((c) => c.toDate).sort()[0] ?? "9999-12-31";
  return same
    .filter((c) => c.guess === "SELL" && c.toDate < nextIn)
    .flatMap((c) => c.cash)
    .filter((r) => (r.category ?? "").startsWith("Income"));
}

export type Retagged = { id: string; category: string | null; categorySource: string | null };

export function parseRetagged(json: string | null | undefined): Retagged[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Open = needs an answer: shares in or out that nothing explained, not answered yet. */
export function isOpen(c: { guess: PositionGuess; review?: { kind?: string | null } | null }): boolean {
  return (c.guess === "SHARES_IN" || c.guess === "SHARES_OUT") && !c.review?.kind;
}

/** Changes by day, newest first; within a day, open ones first, then by account and holding. */
export function groupByDay<T extends { toDate: string; account?: string; holdingKey: string; guess: PositionGuess; review?: { kind?: string | null } | null }>(changes: T[]): Array<{ date: string; changes: T[]; open: number }> {
  const byDay = new Map<string, T[]>();
  for (const c of changes) {
    if (!byDay.has(c.toDate)) byDay.set(c.toDate, []);
    byDay.get(c.toDate)!.push(c);
  }
  return [...byDay.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, list]) => ({
      date,
      open: list.filter(isOpen).length,
      changes: list.sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || (a.account ?? "").localeCompare(b.account ?? "") || a.holdingKey.localeCompare(b.holdingKey)),
    }));
}

/** A day's bulk answer: when it has two or more open changes going the same way, they can all be marked at once. */
export function dayBulkAnswers<T extends { delta: number; guess: PositionGuess; review?: { kind?: string | null } | null }>(changes: T[]): Array<{ kind: ReviewKind; label: string; changes: T[] }> {
  const open = changes.filter(isOpen);
  const outs = open.filter((c) => c.delta < 0);
  const ins = open.filter((c) => c.delta > 0);
  return [
    ...(outs.length >= 2 ? [{ kind: "SELL" as const, label: `Mark all ${outs.length} sold`, changes: outs }] : []),
    ...(ins.length >= 2 ? [{ kind: "BUY" as const, label: `Mark all ${ins.length} bought`, changes: ins }] : []),
  ];
}
