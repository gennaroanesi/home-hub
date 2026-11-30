// The cash-flow forecast on the finance overview (web, and the phone through
// get_finance_summary): today's balance across the checking accounts, then each
// scheduled payment in the next weeks with the balance after it, so a dip
// below the buffer shows before it happens.
//
// - Accounts: outlookAccounts (lib/finance/ledger.ts).
// - Payments: each live schedule's occurrences from today to the horizon.
//   One still unpaid a little past its due date (within half a period: the
//   sync hasn't seen it yet) counts as overdue, since the money hasn't left.
// - A transfer between two of these accounts is one row that moves money
//   between them: the total doesn't change, each account's balance does.
// - Buffer: each account's minBalance; the total's is their sum. A row is
//   `low` when the total drops below it or its account drops below its own.
// - What-ifs (the Cash flow page): schedule-shaped drafts passed in with
//   `whatIf: true`, run through the same way and flagged on their rows.

import { addDays } from "./dates";
import { halfPeriodDays, isScheduleLive } from "./recurring";
import { occurrencesBetween } from "./dates";
import type { RecurringLike } from "./types";

export type ForecastAccount = { id: string; name?: string | null; currentBalance?: number | null; minBalance?: number | null };

export type ForecastRow = {
  date: string;
  description: string;
  recurringId: string;
  accountId: string;
  toAccountId: string | null;
  /** A draft from the Cash flow page, not a saved schedule. */
  whatIf: boolean;
  /** Every account's balance after this row (id → balance). */
  balances: Record<string, number>;
  /** Change to the total cash (0 for a transfer between two cash accounts). */
  amount: number;
  /** The scheduled amount itself (what moves, for a transfer). */
  scheduled: number;
  account: string;
  /** Set for a transfer between two cash accounts. */
  toAccount: string | null;
  /** Total cash balance after this row. */
  balance: number;
  /** The paying account's balance after this row. */
  accountBalance: number;
  overdue: boolean;
  /** Something dips here: see lowAccount / totalLow. */
  low: boolean;
  /** The total is below the buffer (or below zero). */
  totalLow: boolean;
  /** An account that drops below its own minimum here, with its balance after. */
  lowAccount: { name: string; balance: number; min: number } | null;
};

export type CashForecast = {
  fromIso: string;
  toIso: string;
  /** Total cash balance today. */
  start: number;
  /** Sum of the accounts' buffers (minBalance); 0 when none set. */
  buffer: number;
  rows: ForecastRow[];
  /** Lowest total in the window: today's balance or after any row. */
  lowest: { date: string; balance: number } | null;
  /** Total cash at the horizon. */
  end: number;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export type ForecastSchedule = RecurringLike & { whatIf?: boolean };

export function cashForecast(accounts: ForecastAccount[], schedules: ForecastSchedule[], todayIso: string, days = 30): CashForecast {
  const toIso = addDays(todayIso, days);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const bal = new Map(accounts.map((a) => [a.id, a.currentBalance ?? 0]));
  const start = r2(accounts.reduce((s, a) => s + (a.currentBalance ?? 0), 0));
  const buffer = r2(accounts.reduce((s, a) => s + Math.max(0, a.minBalance ?? 0), 0));

  type Ev = Omit<ForecastRow, "balance" | "accountBalance" | "low" | "totalLow" | "lowAccount" | "balances"> & { deltas: Array<[string, number]> };
  const events: Ev[] = [];
  for (const r of schedules) {
    if (!isScheduleLive(r, todayIso) && !(r.active !== false && r.nextDate && r.nextDate < todayIso)) continue;
    const amt = r.amount ?? 0;
    if (!amt) continue;
    const from = byId.get(r.accountId);
    const to = r.type === "TRANSFER" && r.toAccountId ? byId.get(r.toAccountId) : undefined;
    if (!from && !to) continue;
    // A late payment counts for a while (the sync hasn't matched it yet); older ones are stale.
    const lateFrom = addDays(todayIso, -halfPeriodDays(r.cadence));
    for (const date of occurrencesBetween(r, lateFrom, toIso)) {
      const deltas: Array<[string, number]> = [];
      let total = 0;
      if (r.type === "TRANSFER") {
        const move = Math.abs(amt);
        if (from) deltas.push([from.id, -move]), (total -= move);
        if (to) deltas.push([to.id, move]), (total += move);
      } else if (from) {
        deltas.push([from.id, amt]);
        total += amt;
      }
      if (!deltas.length) continue;
      events.push({
        date: date < todayIso ? todayIso : date,
        description: r.description ?? "",
        recurringId: r.id,
        accountId: (from ?? to)!.id,
        toAccountId: from && to ? to.id : null,
        whatIf: !!r.whatIf,
        amount: r2(total),
        scheduled: amt,
        account: (from ?? to)!.name ?? "",
        toAccount: from && to ? (to.name ?? "") : null,
        overdue: date < todayIso,
        deltas,
      });
    }
  }
  // Money in before money out on the same day (a paycheck lands before the bills).
  events.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount || a.description.localeCompare(b.description));

  let total = start;
  let lowest: CashForecast["lowest"] = { date: todayIso, balance: start };
  const rows: ForecastRow[] = events.map(({ deltas, ...e }) => {
    total = r2(total + e.amount);
    let lowAccount: ForecastRow["lowAccount"] = null;
    for (const [id, d] of deltas) {
      const v = r2((bal.get(id) ?? 0) + d);
      bal.set(id, v);
      const min = byId.get(id)?.minBalance;
      if (d < 0 && min != null && v < min && !lowAccount) lowAccount = { name: byId.get(id)?.name ?? "", balance: v, min };
    }
    if (!lowest || total < lowest.balance) lowest = { date: e.date, balance: total };
    const totalLow = (buffer > 0 && total < buffer) || total < 0;
    return { ...e, balance: total, accountBalance: bal.get(deltas[0][0]) ?? 0, balances: Object.fromEntries(bal), low: totalLow || !!lowAccount, totalLow, lowAccount };
  });
  return { fromIso: todayIso, toIso, start, buffer, rows, lowest, end: r2(total) };
}

/**
 * The most that can leave `accountId` on `dateIso` without the account
 * dropping below its own minimum (or zero), nor the total below the buffer
 * (or zero), at any point from that day to the horizon. Rounded down to the
 * dollar; 0 when there's no room. Null when the account isn't in the forecast.
 */
export function safeToPay(f: CashForecast, accounts: ForecastAccount[], accountId: string, dateIso: string): number | null {
  const acct = accounts.find((a) => a.id === accountId);
  if (!acct) return null;
  const before = f.rows.filter((r) => r.date < dateIso);
  const after = f.rows.filter((r) => r.date >= dateIso);
  const last = before[before.length - 1];
  const acctPoints = [last ? (last.balances[accountId] ?? 0) : (acct.currentBalance ?? 0), ...after.map((r) => r.balances[accountId] ?? 0)];
  const totalPoints = [last ? last.balance : f.start, ...after.map((r) => r.balance)];
  const room = Math.min(Math.min(...acctPoints) - Math.max(0, acct.minBalance ?? 0), Math.min(...totalPoints) - f.buffer);
  return Math.max(0, Math.floor(room));
}
