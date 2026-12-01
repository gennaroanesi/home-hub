// A scheduled transaction's payment history: the posted transactions linked
// to it (`homeFinanceTransaction.recurringId`, read with scheduleTransactions
// in lib/finance/data.ts). Shown in the schedule's History window (web
// Scheduled page, phone Scheduled screen); Janet / hh read the same rows with
// list_finance_transactions' recurringId. Pure.

import { daysBetween, round2 } from "./dates";

export type HistoryTx = { id: string; date?: string | null; amount?: number | null; status?: string | null; description?: string | null; accountId: string };

export type ScheduleHistoryRow<T extends HistoryTx = HistoryTx> = T & {
  /** Paid amount minus the scheduled amount (0 when it matches to the cent). */
  diff: number;
  /** Days since the payment before it (null for the first). */
  gapDays: number | null;
};

export type ScheduleHistory<T extends HistoryTx = HistoryTx> = {
  /** Posted payments, newest first. */
  rows: Array<ScheduleHistoryRow<T>>;
  /** Linked but still pending. */
  pending: T[];
  count: number;
  total: number;
  average: number | null;
  first: string | null;
  last: string | null;
  /** Middle of the gaps between payments: how often it really comes. */
  typicalGapDays: number | null;
};

export function scheduleHistory<T extends HistoryTx>(txs: T[], scheduledAmount: number | null | undefined): ScheduleHistory<T> {
  const pending = txs.filter((t) => t.status === "PENDING");
  const posted = txs.filter((t) => t.status !== "PENDING" && t.date).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  const want = scheduledAmount ?? 0;
  const ascending = posted.map((t, i) => ({
    ...t,
    diff: want ? round2((t.amount ?? 0) - want) : 0,
    gapDays: i ? daysBetween(posted[i - 1].date!, t.date!) : null,
  }));
  const total = round2(posted.reduce((s, t) => s + (t.amount ?? 0), 0));
  const gaps = ascending.map((r) => r.gapDays).filter((g): g is number => g != null).sort((a, b) => a - b);
  return {
    rows: ascending.reverse(),
    pending,
    count: posted.length,
    total,
    average: posted.length ? round2(total / posted.length) : null,
    first: posted[0]?.date ?? null,
    last: posted[posted.length - 1]?.date ?? null,
    typicalGapDays: gaps.length ? gaps[Math.floor(gaps.length / 2)] : null,
  };
}
