// Search on the Scheduled lists (web /finance/scheduled and the phone's
// Scheduled screen): every word typed must appear somewhere in the
// schedule's description, category, match pattern, notes, amount or the
// names given for its account / person. The web pane's filters (whose
// budget, type, category, account, autopay) are scheduleFilterMatches.

import { categoryCovers } from "./categories";

export type SearchableSchedule = {
  description?: string | null;
  category?: string | null;
  matchPattern?: string | null;
  notes?: string | null;
  amount?: number | null;
};

export function scheduleMatches(s: SearchableSchedule, query: string, extra: Array<string | null | undefined> = []): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const amount = Math.abs(Number(s.amount ?? 0));
  const text = [s.description, s.category, s.matchPattern, s.notes, amount ? amount.toFixed(2) : "", amount ? String(Math.round(amount)) : "", ...extra]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words.every((w) => text.includes(w.replace(/[$,]/g, "")) || text.includes(w));
}

/** The Scheduled page's filters (web pane): empty = no filter. */
export type ScheduleFilters = {
  /** EXPENSE / INCOME / TRANSFER */
  types: string[];
  /** "household" or a person id: the schedule's budget (scheduleLedger). */
  ledger: string;
  /** A parent covers its sub-categories. */
  cats: string[];
  /** Paid from or into any of these. */
  accounts: string[];
  /** "auto" | "manual" */
  pays: string;
};

export const NO_SCHEDULE_FILTERS: ScheduleFilters = { types: [], ledger: "", cats: [], accounts: [], pays: "" };

export function scheduleFilterCount(f: ScheduleFilters): number {
  return f.types.length + f.cats.length + f.accounts.length + (f.ledger ? 1 : 0) + (f.pays ? 1 : 0);
}

export function scheduleFilterMatches(
  s: { type?: string | null; category?: string | null; accountId?: string | null; toAccountId?: string | null; autopay?: boolean | null },
  f: ScheduleFilters,
  ledgerOfSchedule: string,
): boolean {
  if (f.types.length && !f.types.includes(s.type ?? "EXPENSE")) return false;
  if (f.ledger && ledgerOfSchedule !== f.ledger) return false;
  if (f.cats.length && !f.cats.some((c) => !!s.category && categoryCovers(c, s.category))) return false;
  if (f.accounts.length && !f.accounts.some((a) => a === s.accountId || a === s.toAccountId)) return false;
  if (f.pays === "auto" && s.autopay === false) return false;
  if (f.pays === "manual" && s.autopay !== false) return false;
  return true;
}

/**
 * The Scheduled page filtered to what a budget line counts: its budget, its
 * categories (none for an "everything else" line) and spending only. Web
 * path; the phone reads the same query params (lib/deep-link.ts).
 */
export function scheduledHref(ledger: string | null | undefined, categories: string[] = [], opts: { type?: string; anyBudget?: boolean } = {}): string {
  const params = new URLSearchParams();
  if (!opts.anyBudget) params.set("ledger", ledger?.trim() || "household");
  if (categories.length) params.set("cat", categories.join(","));
  params.set("type", opts.type ?? "EXPENSE");
  return `/finance/scheduled?${params.toString()}`;
}
