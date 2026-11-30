// Saving planned schedule links (planScheduleLinks, lib/finance/recurring.ts):
// each linked row takes the schedule's category (unless set by hand) and,
// when the schedule has one, its budget; then each schedule moves on to the
// due date after its last linked row (never back). Shared by
// link_finance_schedules, the CSV import and the finance sync's catch-up pass
// (a pending payment that settled after it was stored, so it was never linked).

import { accountLedger, canTakeScheduleLedger } from "./ledger";
import { planScheduleLinks } from "./recurring";
import type { RecurringLike, TxLike } from "./types";

type Plan = ReturnType<typeof planScheduleLinks<RecurringLike>>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DataClient = { models: { homeFinanceTransaction: { update: (x: any) => Promise<{ errors?: { message: string }[] | null }> }; homeFinanceRecurring: { update: (x: any) => Promise<{ errors?: { message: string }[] | null }> } } };

/** Throws on the first failed write (the caller reports it). */
export async function saveScheduleLinks(client: DataClient, plan: Plan, accounts: Array<{ id: string; ownerPersonIds?: (string | null)[] | null }>): Promise<void> {
  for (const l of plan) {
    const tx = l.tx as TxLike & { id: string; categorySource?: string | null; ledger?: string | null; ledgerSource?: string | null };
    const category = l.rule.category?.trim();
    const ledger = (l.rule as RecurringLike & { ledger?: string | null }).ledger?.trim();
    const r = await client.models.homeFinanceTransaction.update({
      id: tx.id,
      recurringId: l.rule.id,
      ...(category && tx.categorySource !== "MANUAL" ? { category, categorySource: "RULE" } : {}),
      ...(ledger && canTakeScheduleLedger(tx, accountLedger(accounts.find((a) => a.id === tx.accountId))) ? { ledger, ledgerSource: "SCHEDULE" } : {}),
    });
    if (r.errors?.length) throw new Error(`${tx.date} ${tx.description}: ${r.errors[0].message}`);
  }
  const last = new Map<string, Plan[number]>();
  for (const l of plan) last.set(l.rule.id, l);
  for (const l of last.values()) {
    const current = l.rule.nextDate ?? "";
    const patch: Record<string, unknown> | null =
      l.rule.cadence === "ONCE"
        ? { active: false }
        : l.nextDate && l.nextDate > current
          ? { nextDate: l.nextDate, ...(l.rule.endDate && l.nextDate > l.rule.endDate ? { active: false } : {}) }
          : null;
    if (!patch) continue;
    const r = await client.models.homeFinanceRecurring.update({ id: l.rule.id, ...patch });
    if (r.errors?.length) throw new Error(`${l.rule.description}: ${r.errors[0].message}`);
  }
}
