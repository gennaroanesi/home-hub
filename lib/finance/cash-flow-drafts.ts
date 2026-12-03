// The Cash flow page (pages/finance/cash-flow.tsx): which accounts a view
// counts, and what-if drafts, run through cashForecast like schedules and
// saved as real ones through save_finance_schedule.

import type { Cadence } from "./dates";
import type { ForecastSchedule } from "./cash-forecast";
import { outlookAccounts } from "./ledger";

export const CASH_FLOW_VIEWS = ["checking", "savings", "everything", "custom"] as const;
export type CashFlowView = (typeof CASH_FLOW_VIEWS)[number];
export const CASH_FLOW_VIEW_LABELS: Record<CashFlowView, string> = {
  checking: "Checking",
  savings: "Checking + savings",
  everything: "Everything you own",
  custom: "Pick accounts",
};

const OWNED = new Set(["CHECKING", "SAVINGS", "CASH", "BROKERAGE", "RETIREMENT"]);

/**
 * The accounts a view counts. Checking / + savings are the overview card's
 * scopes; "everything" adds investments (an RSU vest into brokerage, a
 * 401k contribution), never cards or loans (owed, not owned); "custom" is
 * the picked ids.
 */
export function accountsForView<T extends { id: string; active?: boolean | null; type?: string | null; ownerPersonIds?: (string | null)[] | null }>(
  accounts: T[],
  view: CashFlowView,
  customIds: string[] = [],
): T[] {
  if (view === "checking" || view === "savings") return outlookAccounts(accounts, "household", view);
  if (view === "everything") return accounts.filter((a) => a.active !== false && OWNED.has(a.type ?? ""));
  return accounts.filter((a) => customIds.includes(a.id));
}

export type DraftKind = "out" | "in" | "transfer";

/** A what-if: a payment that isn't scheduled (yet). Amount is always positive; `kind` says which way. */
export type CashFlowDraft = {
  id: string;
  description: string;
  kind: DraftKind;
  amount: number;
  accountId: string;
  /** Transfer: where it goes (a card, savings, brokerage…). */
  toAccountId?: string | null;
  date: string;
  cadence: Cadence;
  endDate?: string | null;
};

export const DRAFT_KIND_LABELS: Record<DraftKind, string> = { out: "Money out", in: "Money in", transfer: "Transfer" };

const TYPE: Record<DraftKind, "EXPENSE" | "INCOME" | "TRANSFER"> = { out: "EXPENSE", in: "INCOME", transfer: "TRANSFER" };

/** The draft as a schedule cashForecast reads (flagged whatIf). */
export function draftToSchedule(d: CashFlowDraft): ForecastSchedule {
  return {
    id: d.id,
    accountId: d.accountId,
    toAccountId: d.kind === "transfer" ? (d.toAccountId ?? null) : null,
    type: TYPE[d.kind],
    amount: d.kind === "out" ? -Math.abs(d.amount) : Math.abs(d.amount),
    cadence: d.cadence,
    nextDate: d.date,
    startDate: d.date,
    endDate: d.endDate || null,
    description: d.description,
    active: true,
    whatIf: true,
  };
}

/** The save_finance_schedule input that makes the draft a real schedule (the op signs the amount by type). */
export function draftToScheduleInput(d: CashFlowDraft) {
  return {
    description: d.description.trim(),
    type: TYPE[d.kind],
    amount: Math.abs(d.amount),
    cadence: d.cadence,
    nextDate: d.date,
    endDate: d.endDate || null,
    accountId: d.accountId,
    toAccountId: d.kind === "transfer" ? (d.toAccountId ?? null) : null,
    autopay: false,
    active: true,
  };
}

/** Why a draft can't be used yet, or null. */
export function draftProblem(d: Pick<CashFlowDraft, "description" | "amount" | "accountId" | "date" | "kind" | "toAccountId">): string | null {
  if (!d.description.trim()) return "Give it a name";
  if (!(d.amount > 0)) return "Amount must be more than 0";
  if (!d.accountId) return "Pick an account";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return "Pick a date";
  if (d.kind === "transfer" && (!d.toAccountId || d.toAccountId === d.accountId)) return "Pick where it goes";
  return null;
}
