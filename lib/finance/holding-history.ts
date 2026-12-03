// Position history (homeFinanceHoldingSnapshot): each invested account's
// positions as they stood on a day. finance-sync upserts the day's rows from
// the positions it just stored; a position that sold out that day gets a
// quantity 0 row, so "had 10, now none" is a change and not a gap.

export type HoldingNow = {
  holdingKey: string;
  ticker?: string | null;
  description?: string | null;
  quantity: number;
  marketValue?: number | null;
  costBasisTotal?: number | null;
};

export type HoldingSnapshotRow = {
  accountId: string;
  date: string;
  holdingKey: string;
  ticker: string | null;
  description: string | null;
  quantity: number;
  price: number | null;
  marketValue: number | null;
  costBasisTotal: number | null;
  capturedAt: string;
};

/** Price per share from value and quantity, when both are known. */
export function impliedPrice(quantity: number, marketValue: number | null | undefined): number | null {
  if (marketValue == null || !quantity) return null;
  return Math.round((marketValue / quantity) * 10000) / 10000;
}

/** The day's rows for one account: every current position, plus a 0 row for each sold out today. */
export function holdingSnapshotRows(input: {
  accountId: string;
  date: string;
  holdings: HoldingNow[];
  soldOut?: string[];
  capturedAt: string;
}): HoldingSnapshotRow[] {
  const rows: HoldingSnapshotRow[] = input.holdings.map((h) => ({
    accountId: input.accountId,
    date: input.date,
    holdingKey: h.holdingKey,
    ticker: h.ticker ?? null,
    description: h.description ?? null,
    quantity: h.quantity,
    price: impliedPrice(h.quantity, h.marketValue),
    marketValue: h.marketValue ?? null,
    costBasisTotal: h.costBasisTotal ?? null,
    capturedAt: input.capturedAt,
  }));
  const held = new Set(rows.map((r) => r.holdingKey));
  for (const key of input.soldOut ?? []) {
    if (held.has(key)) continue;
    rows.push({ accountId: input.accountId, date: input.date, holdingKey: key, ticker: key.startsWith("FUND:") ? null : key, description: null, quantity: 0, price: null, marketValue: 0, costBasisTotal: null, capturedAt: input.capturedAt });
  }
  return rows;
}

export type PositionChange = {
  accountId: string;
  holdingKey: string;
  ticker: string | null;
  /** The last day it was seen before the change. */
  fromDate: string;
  /** The day the new quantity was first seen. */
  toDate: string;
  before: number;
  after: number;
  delta: number;
  /** Price on toDate (or fromDate for a sale to zero). */
  price: number | null;
};

/**
 * Changes in shares between consecutive days of each account's history. A
 * day is a day the account has rows; on such a day, a position with no row
 * held none (a vest that opens a new position is 0 → 81, and history copied
 * from gennaroanesi.com has no 0 rows for sold-out positions). Days the
 * account has no rows at all are skipped (it didn't sync).
 */
export function positionChanges(rows: Array<Pick<HoldingSnapshotRow, "accountId" | "date" | "holdingKey" | "ticker" | "quantity" | "price">>, epsilon = 1e-6): PositionChange[] {
  type Row = (typeof rows)[number];
  const byAccount = new Map<string, Map<string, Map<string, Row>>>();
  for (const r of rows) {
    if (!byAccount.has(r.accountId)) byAccount.set(r.accountId, new Map());
    const days = byAccount.get(r.accountId)!;
    if (!days.has(r.date)) days.set(r.date, new Map());
    days.get(r.date)!.set(r.holdingKey, r);
  }
  const out: PositionChange[] = [];
  for (const [accountId, days] of byAccount) {
    const dates = [...days.keys()].sort();
    for (let i = 1; i < dates.length; i++) {
      const prev = days.get(dates[i - 1])!;
      const cur = days.get(dates[i])!;
      for (const key of new Set([...prev.keys(), ...cur.keys()])) {
        const a = prev.get(key);
        const b = cur.get(key);
        const before = a?.quantity ?? 0;
        const after = b?.quantity ?? 0;
        const delta = after - before;
        if (Math.abs(delta) <= epsilon) continue;
        out.push({
          accountId,
          holdingKey: key,
          ticker: b?.ticker ?? a?.ticker ?? null,
          fromDate: dates[i - 1],
          toDate: dates[i],
          before,
          after,
          delta: Math.round(delta * 1e6) / 1e6,
          price: (after ? b?.price : null) ?? a?.price ?? b?.price ?? null,
        });
      }
    }
  }
  return out.sort((a, b) => a.toDate.localeCompare(b.toDate) || a.holdingKey.localeCompare(b.holdingKey));
}

// ── What a change was ─────────────────────────────────────────────────────────

/** A cash row in the same account (homeFinanceTransaction). */
export type CashRow = { id: string; date: string; amount: number; description?: string | null; category?: string | null; status?: string | null };

/**
 * BUY / SELL: cash in the account explains it (money out ≈ shares × price,
 * or money in). SHARES_IN / SHARES_OUT: shares arrived or left with no cash
 * to match (an RSU vest, shares moved between accounts), for the person to
 * say what it was.
 */
export type PositionGuess = "BUY" | "SELL" | "SHARES_IN" | "SHARES_OUT";

export type ExplainedChange = PositionChange & {
  guess: PositionGuess;
  /** |shares| × price that day, when the price is known. */
  value: number | null;
  /** The cash rows that explain a BUY / SELL. */
  cash: CashRow[];
  /** $0 rows naming the security in the window (how Schwab shows shares deposited). */
  noCashRows: CashRow[];
};

/** How far off the day's price the cash may be (trades fill at another price than the close). */
const PRICE_TOLERANCE = 0.15;
/** Cash posts on the settlement date, a business day or two after the trade (more over a holiday). */
const DAYS_AFTER = 4;
/** Schwab's $0 "shares deposited" rows can be dated a day or two before the position shows. */
const NO_CASH_DAYS_BEFORE = 2;

const MOVE = /\b(transfer|overdraft to|journal|ach|wire)\b/i;

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Words that name the security in a row ("ACME" for "ACME CORP CLASS A"). */
function names(row: CashRow, change: Pick<PositionChange, "ticker" | "holdingKey">, description?: string | null): boolean {
  const text = (row.description ?? "").toUpperCase();
  if (change.ticker && new RegExp(`\\b${change.ticker.replace(/[^A-Z0-9]/g, "")}\\b`).test(text)) return true;
  const first = (description ?? change.holdingKey.replace(/^FUND:/, "")).toUpperCase().split(/\s+/).find((w) => w.length >= 4);
  return !!first && text.includes(first);
}

/**
 * Explain each change from the account's cash rows: for a rise, money out
 * naming the security (or, failing that, any money out) that adds up to
 * about the shares' value; for a fall, money in the same way. Rows used for
 * one change aren't used again. Transfers never explain a trade.
 */
export function explainPositionChanges(changes: PositionChange[], rows: CashRow[], descriptions: Map<string, string | null> = new Map()): ExplainedChange[] {
  const used = new Set<string>();
  const posted = rows.filter((r) => r.status !== "PENDING");
  return changes.map((ch) => {
    const value = ch.price != null ? Math.round(Math.abs(ch.delta) * ch.price * 100) / 100 : null;
    const inWindow = posted.filter((r) => r.date > ch.fromDate && r.date <= addDaysIso(ch.toDate, DAYS_AFTER));
    const desc = descriptions.get(`${ch.accountId}|${ch.holdingKey}`) ?? null;
    const noCashFrom = addDaysIso(ch.fromDate, -NO_CASH_DAYS_BEFORE);
    const noCashRows = posted.filter((r) => r.date >= noCashFrom && r.date <= addDaysIso(ch.toDate, DAYS_AFTER) && Math.abs(r.amount) < 0.005 && names(r, ch, desc));
    const rising = ch.delta > 0;
    const side = inWindow.filter((r) => !used.has(r.id) && (rising ? r.amount < 0 : r.amount > 0) && !MOVE.test(r.description ?? "") && !/^Transfers?\b/i.test(r.category ?? ""));
    let cash: CashRow[] = [];
    if (value != null && value > 0) {
      const fits = (sum: number) => Math.abs(Math.abs(sum) - value) <= value * PRICE_TOLERANCE;
      const named = side.filter((r) => names(r, ch, desc));
      const namedSum = named.reduce((s, r) => s + r.amount, 0);
      if (named.length && fits(namedSum)) cash = named;
      else {
        const one = [...named, ...side.filter((r) => !named.includes(r))].filter((r) => fits(r.amount)).sort((a, b) => Math.abs(Math.abs(a.amount) - value) - Math.abs(Math.abs(b.amount) - value))[0];
        if (one) cash = [one];
      }
    }
    for (const r of cash) used.add(r.id);
    const guess: PositionGuess = cash.length ? (rising ? "BUY" : "SELL") : rising ? "SHARES_IN" : "SHARES_OUT";
    return { ...ch, guess, value, cash, noCashRows };
  });
}
