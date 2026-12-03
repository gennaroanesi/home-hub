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
 * Changes in shares between consecutive snapshots of each position. A day
 * with no row for a position the account had (and no 0 row) is skipped, not
 * read as zero: the account may just not have synced that day.
 */
export function positionChanges(rows: Array<Pick<HoldingSnapshotRow, "accountId" | "date" | "holdingKey" | "ticker" | "quantity" | "price">>, epsilon = 1e-6): PositionChange[] {
  const series = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${r.accountId}|${r.holdingKey}`;
    if (!series.has(k)) series.set(k, []);
    series.get(k)!.push(r);
  }
  const out: PositionChange[] = [];
  for (const list of series.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const cur = list[i];
      const delta = cur.quantity - prev.quantity;
      if (Math.abs(delta) <= epsilon) continue;
      out.push({
        accountId: cur.accountId,
        holdingKey: cur.holdingKey,
        ticker: cur.ticker ?? prev.ticker ?? null,
        fromDate: prev.date,
        toDate: cur.date,
        before: prev.quantity,
        after: cur.quantity,
        delta: Math.round(delta * 1e6) / 1e6,
        price: cur.price ?? prev.price ?? null,
      });
    }
  }
  return out.sort((a, b) => a.toDate.localeCompare(b.toDate) || a.holdingKey.localeCompare(b.holdingKey));
}
