// The money part of the morning summary, and the private heads-up each
// person gets about their own money: built from get_finance_summary's
// output (its 30-day cash-flow forecast and the month's budget lines), so
// it says exactly what the Finance overview and Cash flow page say.
//
//   - due:  scheduled payments due today or tomorrow, and overdue ones
//   - low:  the first point in the next LOW_WITHIN_DAYS days where an account
//           drops under its minimum, or the total under the buffer
//   - hot:  monthly spending lines already over, or at HOT_SHARE of their
//           amount with more than a third of the month left
//
// The household's brief goes to the WhatsApp group (joint accounts and the
// household budget only); a person's own brief goes to them alone, and
// only when something needs attention (`needsAttention`).

import { addDays, fmtCurrency } from "./dates";

export const LOW_WITHIN_DAYS = 14;
export const HOT_SHARE = 0.9;
/** A line at HOT_SHARE counts as running hot only before this much of the month is gone. */
export const HOT_BEFORE_ELAPSED = 2 / 3;

type SummaryRow = {
  date: string;
  description: string;
  scheduled: number;
  amount: number;
  account: string;
  toAccount?: string | null;
  balance: number;
  overdue: boolean;
  low: boolean;
  totalLow: boolean;
  lowAccount: { name: string; balance: number; min: number } | null;
};

export type SummaryLike = {
  forecast?: { buffer: number; rows: SummaryRow[] } | null;
  budget?: { elapsed: number; lines: { name: string; budgeted: number; spent: number; period: string }[] } | null;
};

export type MoneyBrief = {
  /** `overdue`: its date passed with no transaction matched to it yet (the forecast carries it on today). `incoming`: money in. */
  due: { date: string; description: string; amount: number; account: string; toAccount: string | null; overdue: boolean; incoming: boolean }[];
  low: { date: string; after: string; account: string | null; balance: number; min: number } | null;
  hot: { name: string; spent: number; budgeted: number; over: boolean }[];
};

/** What the brief includes (the morning-summary reminder's money options); missing = everything, defaults above. */
export type MoneyBriefOptions = { due?: boolean; late?: boolean; lowBalance?: boolean; lowWithinDays?: number; hotLines?: boolean; hotShare?: number };

export function moneyBrief(s: SummaryLike, today: string, opts: MoneyBriefOptions = {}): MoneyBrief {
  const tomorrow = addDays(today, 1);
  const rows = s.forecast?.rows ?? [];
  const due = rows
    .filter((r) => (r.overdue ? opts.late !== false : r.date <= tomorrow && opts.due !== false))
    .map((r) => ({ date: r.date, description: r.description, amount: Math.abs(r.scheduled), account: r.account, toAccount: r.toAccount ?? null, overdue: r.overdue, incoming: r.amount > 0 }));

  const lowUntil = addDays(today, opts.lowWithinDays ?? LOW_WITHIN_DAYS);
  const dip = opts.lowBalance === false ? undefined : rows.find((r) => r.low && r.date <= lowUntil);
  const low = dip
    ? dip.lowAccount
      ? { date: dip.date, after: dip.description, account: dip.lowAccount.name, balance: dip.lowAccount.balance, min: dip.lowAccount.min }
      : { date: dip.date, after: dip.description, account: null, balance: dip.balance, min: s.forecast?.buffer ?? 0 }
    : null;

  const elapsed = s.budget?.elapsed ?? 0;
  const hotShare = opts.hotShare ?? HOT_SHARE;
  const hot = (opts.hotLines === false ? [] : s.budget?.lines ?? [])
    .filter((l) => l.period === "MONTHLY" && l.budgeted > 0)
    .filter((l) => l.spent > l.budgeted || (l.spent >= hotShare * l.budgeted && elapsed < HOT_BEFORE_ELAPSED))
    .map((l) => ({ name: l.name, spent: l.spent, budgeted: l.budgeted, over: l.spent > l.budgeted }))
    .sort((a, b) => b.spent / b.budgeted - a.spent / a.budgeted);

  return { due, low, hot };
}

/** Worth a private push: a dip ahead, a line over or running hot, or a payment out with none seen yet. */
export function needsAttention(b: MoneyBrief): boolean {
  return !!b.low || b.hot.length > 0 || b.due.some((d) => d.overdue && !d.incoming);
}

/** Late items listed one by one before "…and N more". */
export const MAX_LATE_LINES = 3;

const money = (n: number) => fmtCurrency(n, { cents: false });

function dayLabel(date: string, today: string): string {
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  const d = new Date(`${date}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** One line per item, most urgent first; plain text with WhatsApp-safe emoji. */
export function moneyBriefLines(b: MoneyBrief, today: string): string[] {
  const out: string[] = [];
  if (b.low) {
    const where = b.low.account ? `${b.low.account} may drop to ${money(b.low.balance)}` : `Checking may drop to ${money(b.low.balance)} in total`;
    const floor = b.low.min > 0 ? ` (under its ${money(b.low.min)} buffer)` : "";
    out.push(`⚠️ ${where} ${dayLabel(b.low.date, today)} after ${b.low.after}${floor}`);
  }
  // Late = its date passed and the sync hasn't matched a transaction to it:
  // not paid, or paid without being linked (Link on the Scheduled page).
  const late = [...b.due.filter((x) => x.overdue && !x.incoming), ...b.due.filter((x) => x.overdue && x.incoming)];
  for (const d of late.slice(0, MAX_LATE_LINES)) {
    out.push(d.incoming ? `• Not in yet: ${d.description} ${money(d.amount)}` : `⚠️ No payment seen yet: ${d.description} ${money(d.amount)}`);
  }
  if (late.length > MAX_LATE_LINES) out.push(`…and ${late.length - MAX_LATE_LINES} more past their date (Scheduled page)`);
  for (const d of b.due.filter((x) => !x.overdue)) {
    const from = d.toAccount ? `${d.account} → ${d.toAccount}` : d.account;
    out.push(`• Due ${dayLabel(d.date, today)}: ${d.description} ${money(d.amount)} from ${from}`);
  }
  for (const h of b.hot) {
    out.push(h.over ? `🔴 ${h.name}: ${money(h.spent)} of ${money(h.budgeted)}, over` : `🟠 ${h.name}: ${money(h.spent)} of ${money(h.budgeted)} already`);
  }
  return out;
}

/** The "*Money*" section of the morning WhatsApp message, or null when there's nothing to say. */
export function moneySection(b: MoneyBrief, today: string): string | null {
  const lines = moneyBriefLines(b, today);
  return lines.length ? `*Money*\n${lines.join("\n")}` : null;
}
