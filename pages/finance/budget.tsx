"use client";

// /finance/budget — the household budget for a month, quarter or year:
// what each of us planned to put in vs what came in, what went to savings,
// each spending line's pace, what isn't budgeted, and every budget series
// with its versions. Every line and every "Not budgeted" category opens to
// its transactions, each recategorized in place (BudgetTxList).
// Computation is lib/finance/budget.ts (householdBudget); writes go
// through the save_finance_budget op, which versions lines.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import NextLink from "next/link";
import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { Spinner, addToast } from "@heroui/react";
import { FaChevronDown, FaChevronUp, FaExclamationTriangle, FaHistory, FaPen, FaPlus, FaStop, FaTrash } from "react-icons/fa";

import { NotesText } from "@/components/notes-field";
import { FinanceShell } from "@/components/finance/finance-shell";
import { FinanceCategoryManager } from "@/components/finance/category-manager";
import { financeClient } from "@/components/finance/client";
import { BudgetBar, EmptyState, Money, PersonChip } from "@/components/finance/ui";
import { useFinanceRefs } from "@/components/finance/use-finance-refs";
import { BudgetTxList } from "@/components/finance/budget-tx-list";
import { BudgetLineModal, draftFromLine, emptyDraft, type BudgetDraft } from "@/components/finance/budget-line-modal";
import { callOp } from "@/lib/ops-client";
import {
  BUDGET_PERIOD_LABELS,
  bucketCategories,
  isCatchAllLine,
  uncoveredTransactions,
  budgetTransactions,
  budgetTxRange,
  spanRange,
  balanceChanges,
  fundingUse,
  fundingUseText,
  spanSpreadNote,
  spreadNote,
  savingsAccounts,
  householdBudget,
  listBudgetSeries,
  seedFromHistory,
  type BudgetLine,
  type BudgetLineView,
  type BudgetPeriod,
  type CategorySeed,
} from "@/lib/finance/budget";
import { fmtCurrency, fmtDate, monthEnd, monthStart, monthsIn, shiftMonth, todayIso } from "@/lib/finance/dates";
import { periodContaining } from "@/lib/finance/periods";
import { PeriodPicker, usePeriod } from "@/components/finance/period-picker";
import { CadenceFilter, useCadenceFilter } from "@/components/finance/cadence-filter";
import { householdAccounts, budgetAccounts, budgetRows } from "@/lib/finance/accounts";
import { listBudgetLines, listSchedules, listTransactions, savingsBalanceHistory } from "@/lib/finance/data";
import { ALL_LEDGERS, HOUSEHOLD, accountLedger, allLedgersBudget, filterLedgerView, ledgerBudget, ledgerLabel, linesForLedger, paidDirectlyOnLine, schedulesInOtherBudgets, txsForLedger } from "@/lib/finance/ledger";
import { LedgerTabs, useLedger } from "@/components/finance/ledger-tabs";
import { SearchSelect } from "@/components/search-select";
import { scheduledHref } from "@/lib/finance/schedule-search";

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function BudgetPage() {
  const refs = useFinanceRefs();
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const today = todayIso();
  // Whose budget: household, a person (their own money), or everything (?ledger=).
  const ledgerState = useLedger(refs.people);
  const { ledger, setLedger, personal, label: whose } = ledgerState;
  const ledgerPeopleList = ledgerState.people;
  const { period, range, setPeriod } = usePeriod(() => periodContaining("month", today));

  const [lines, setLines] = useState<BudgetLine[]>([]);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [txs, setTxs] = useState<any[]>([]);
  const [balanceHistory, setBalanceHistory] = useState<Map<string, Array<{ date: string; balance: number }>>>(new Map());
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [draft, setDraft] = useState<BudgetDraft | null>(null);
  const [seeds, setSeeds] = useState<CategorySeed[] | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [pickTarget, setPickTarget] = useState<string>("");
  const [savingCat, setSavingCat] = useState<Set<string>>(new Set());

  // Invested accounts too, for their income only (budgetRows): an RSU vest tagged Income: RSU.
  const activeAccountIds = useMemo(() => budgetAccounts(refs.accounts).map((a) => a.id), [refs.accounts]);

  const load = useCallback(async () => {
    if (refs.loading) return;
    setLoading(true);
    try {
      const [l, s] = await Promise.all([listBudgetLines(financeClient), listSchedules(financeClient)]);
      // Lines for a stretch of dates count everything since they started.
      const t = budgetRows(await listTransactions(financeClient, { ...budgetTxRange(l, range), accountIds: activeAccountIds }), refs.accounts);
      // Savings lines on accounts are measured by balance change.
      setBalanceHistory(await savingsBalanceHistory(financeClient, l, range.fromIso));
      setLines(l);
      setSchedules(s);
      setTxs(t);
    } catch (e) {
      addToast({ title: "Couldn't load the budget", description: e instanceof Error ? e.message : String(e), color: "danger" });
    } finally {
      setLoading(false);
    }
  }, [refs.loading, range.fromIso, range.toIso, activeAccountIds]);

  useEffect(() => {
    load();
  }, [load]);

  const { include, setInclude } = useCadenceFilter(period.kind);
  const fullView = useMemo(
    () =>
      ledger === ALL_LEDGERS
        ? allLedgersBudget(ledgerPeopleList.map((p) => p.id), lines, txs, schedules, refs.accounts, range, today, balanceChanges(balanceHistory, range, today))
        : ledgerBudget(ledger, lines, txs, schedules, refs.accounts, range, today, balanceChanges(balanceHistory, range, today)),
    [ledger, ledgerPeopleList, lines, txs, schedules, refs.accounts, range, today, balanceHistory],
  );
  const view = useMemo(() => filterLedgerView(fullView, include), [fullView, include]);
  // What each income / contribution line's funded lines used, on the whole budget (a line hidden by Include still counts).
  const uses = useMemo(() => fundingUse(fullView), [fullView]);
  // Income / contribution lines a line can say it's paid for by (the line editor's "Paid for by").
  const fundingLines = useMemo(
    () =>
      listBudgetSeries(lines, today)
        .filter((x) => x.kind === "INCOME")
        .map((x) => ({ seriesId: x.seriesId, name: x.latest.name, ledger: x.latest.ledger?.trim() || HOUSEHOLD, personId: x.latest.personId ?? null })),
    [lines, today],
  );
  const series = useMemo(() => listBudgetSeries(ledger === ALL_LEDGERS ? lines : linesForLedger(lines, ledger), today), [lines, ledger, today]);
  // A line's transactions are its own ledger's share of each charge.
  const txsOf = (lineLedger: string | null | undefined) => txsForLedger(txs, refs.accounts, lineLedger?.trim() || HOUSEHOLD);
  const elapsed = view.expenseViews[0]?.elapsed ?? view.incomeViews[0]?.elapsed;
  // New lines and changes start no earlier than this month: past months keep their budget.
  const newFrom = range.fromIso > monthStart(today) ? range.fromIso : monthStart(today);

  async function endSeries(seriesId: string, name: string) {
    // Ends with this month: the current month keeps it, the next one doesn't.
    const endOn = monthEnd(today);
    if (!confirm(`End “${name}” on ${fmtDate(endOn, { month: "short", day: "numeric", year: "numeric" })}? Past months keep it.`)) return;
    const r = await callOp(financeClient, "save_finance_budget", { seriesId, endOn });
    if ("error" in r) addToast({ title: "Couldn't end it", description: r.error, color: "danger" });
    else {
      addToast({ title: `Ended “${name}”`, color: "success" });
      load();
    }
  }

  async function removeVersion(seriesId: string, v: BudgetLine, only: boolean) {
    const when = `${fmtDate(v.effectiveFrom, { month: "short", day: "numeric", year: "numeric" })} → ${v.effectiveTo ? fmtDate(v.effectiveTo, { month: "short", day: "numeric", year: "numeric" }) : "open"}`;
    const ask = only
      ? `Delete “${v.name}”? It's its only version, so the line goes away entirely, past periods included. To stop it from a date and keep its history, use End instead.`
      : `Remove the ${fmtCurrency(v.amount, { cents: false })} version of “${v.name}” (${when})? The version before it takes those days back, if it runs right up to it.`;
    if (!confirm(ask)) return;
    const r = await callOp(financeClient, "save_finance_budget", { seriesId, removeVersionId: v.id });
    if ("error" in r) addToast({ title: "Couldn't remove it", description: r.error, color: "danger" });
    else {
      addToast({ title: only ? "Line deleted" : "Version removed", color: "success" });
      load();
    }
  }

  async function startFromHistory() {
    setSeeding(true);
    try {
      const lastFull = shiftMonth(monthStart(today), -1);
      const from = shiftMonth(lastFull, -2);
      const hist = budgetRows(await listTransactions(financeClient, { fromIso: from, toIso: monthEnd(lastFull), accountIds: activeAccountIds }), refs.accounts);
      setSeeds(seedFromHistory(txsForLedger(hist, refs.accounts, ledger), monthsIn({ fromIso: from, toIso: lastFull })));
    } finally {
      setSeeding(false);
    }
  }

  /** Recategorize one row from a budget list: saved through the op, the row updated in place so the budget recomputes. */
  async function recategorize(t: any, picked: string | null) {
    const before = { category: t.category ?? null, categorySource: t.categorySource ?? null };
    if ((picked ?? null) === before.category && before.categorySource !== "LLM") return;
    const patch = { category: picked, categorySource: picked ? "MANUAL" : null };
    const setRow = (p: Record<string, unknown>) => setTxs((ts) => ts.map((x) => (x.id === t.id ? { ...x, ...p } : x)));
    setRow(patch);
    setSavingCat((s) => new Set(s).add(t.id));
    let error: string | null = null;
    try {
      const r = await callOp(financeClient, "update_finance_transaction", { transactionId: t.id, category: picked });
      if ("error" in r) error = r.error;
      else if (r.result.newCategories.length) void refs.reload();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    setSavingCat((s) => {
      const n = new Set(s);
      n.delete(t.id);
      return n;
    });
    if (error) {
      setRow(before);
      addToast({ title: "Couldn't change the category", description: error, color: "danger" });
    }
  }
  const txList = (rows: any[], allHref?: string) => <BudgetTxList txs={rows} categories={refs.categories} rules={refs.rules} saving={savingCat} onRecategorize={recategorize} allHref={allHref} />;
  // What the other spending lines in a ledger cover (all of them, whatever the
  // cadence filter shows): an "everything else" line lists the rest.
  const coveredIn = (lineLedger: string | null | undefined) =>
    [...fullView.expenseViews, ...fullView.spanViews].filter((v) => (v.line.ledger?.trim() || HOUSEHOLD) === (lineLedger?.trim() || HOUSEHOLD)).flatMap((v) => bucketCategories(v.line));
  // Transactions for one budget row: same budget, same dates, the row's own categories only.
  const txHref = (cats: string[], r: { fromIso: string; toIso: string }, opts: { ledger?: string | null; exact?: boolean; except?: string[] } = {}) => {
    const q = new URLSearchParams({ category: cats.join(","), from: r.fromIso, to: r.toIso > today ? today : r.toIso });
    const l = opts.ledger === undefined ? (ledger === ALL_LEDGERS ? null : ledger) : opts.ledger;
    if (l) q.set("ledger", l);
    if (opts.exact) q.set("exact", "1");
    if (opts.except?.length) q.set("except", opts.except.join(","));
    return `/finance/transactions?${q.toString()}`;
  };
  // The other spending lines' categories in a budget: a sub-category with a line of its own isn't this line's.
  const otherCats = (lineLedger: string | null | undefined, mine: string[]) => coveredIn(lineLedger).filter((c) => !mine.includes(c));

  function addToLine(category: string) {
    const target = view.expenseViews.find((v) => v.line.seriesId === pickTarget);
    if (!target) return setDraft(emptyDraft(newFrom, { name: category, categories: [category], ledger: personal ? ledger : HOUSEHOLD }));
    const d = draftFromLine(target.line, newFrom);
    setDraft({ ...d, categories: [...d.categories, category] });
  }

  return (
    <FinanceShell
      title="Budget"
      subtitle="What we planned to put in and spend, and how it's going"
      onSynced={load}
      actions={
        <div className="flex gap-2">
          <Button size="sm" variant="flat" onPress={() => setCategoriesOpen(true)}>
            Categories
          </Button>
          {ledger !== ALL_LEDGERS && (
            <Button size="sm" color="primary" startContent={<FaPlus />} onPress={() => setDraft(emptyDraft(newFrom, { ledger }))}>
              New line
            </Button>
          )}
        </div>
      }
    >
      <LedgerTabs state={ledgerState} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {/* Switching month / quarter / year goes back to that kind's default lines. */}
        <PeriodPicker value={period} onChange={(p) => setPeriod(p, p.kind !== period.kind ? { dropParams: ["include"] } : {})} />
        <CadenceFilter value={include} onChange={setInclude} />
      </div>

      {loading || refs.loading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {view.issues.length > 0 && (
            <Card className="border border-warning-300 bg-warning-50">
              <CardBody className="text-sm gap-1">
                <p className="font-medium flex items-center gap-2">
                  <FaExclamationTriangle className="text-warning-600" /> The budget has {view.issues.length} problem{view.issues.length === 1 ? "" : "s"}
                </p>
                {view.issues.map((i, n) => (
                  <p key={n} className="text-default-700">
                    <span className="font-medium">{i.name}:</span> {i.detail}
                  </p>
                ))}
              </CardBody>
            </Card>
          )}

          {/* Headline */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {view.toHousehold && (view.toHousehold.planned > 0 || view.toHousehold.sent > 0) ? (
              // A personal budget that funds the household: its income lines are
              // planned and measured after the household (ledger.ts ledgerBudget).
              <Stat
                label={`${whose}'s, after the household`}
                value={view.planned}
                sub={
                  <>
                    <IncomeGap planned={view.planned} received={view.received} inProgress={range.toIso >= today} />
                    <span className="block text-default-400">
                      after <Money value={view.toHousehold.sent} /> went to the household
                    </span>
                  </>
                }
              />
            ) : (
              <Stat
                label={ledger === HOUSEHOLD ? "We planned to put in" : ledger === ALL_LEDGERS ? "Planned income, everyone" : `${whose}'s planned income`}
                value={view.planned}
                sub={<IncomeGap planned={view.planned} received={view.received} inProgress={range.toIso >= today} />}
              />
            )}
            <Stat
              label="Budgeted to spend"
              value={view.allocated}
              sub={
                <>
                  {view.unallocated < 0 ? (
                    <span className="text-danger-600">{fmtCurrency(-view.unallocated)} more than comes in</span>
                  ) : (
                    <>{fmtCurrency(view.unallocated)} not allocated</>
                  )}
                  {view.savingsPlanned > 0 && <> after {fmtCurrency(view.savingsPlanned, { cents: false })} to savings</>}
                </>
              }
            />
            <Stat label="Spent on budgeted lines" value={view.spentBudgeted} sub={<>of {fmtCurrency(view.allocated)}</>} />
            <Stat
              label="Spent in total"
              value={view.spentTotal}
              sub={view.overspend > 0 ? <span className="text-danger-600">{fmtCurrency(view.overspend)} over on some lines</span> : "no line over"}
              // Every charge behind the number, in Transactions (same rules: lib/finance/tx-filter.ts "spending").
              href={`/finance/transactions?dir=spending${ledger === ALL_LEDGERS ? "" : `&ledger=${encodeURIComponent(ledger)}`}&from=${range.fromIso}&to=${range.toIso > today ? today : range.toIso}`}
            />
          </div>

          {/* Contributions (household) / income (a person's own, or everyone's) */}
          <Card>
            <CardHeader className="font-semibold">{ledger === HOUSEHOLD ? "Contributions" : "Income"}</CardHeader>
            <CardBody className="gap-3 pt-0">
              {view.incomeViews.length === 0 ? (
                <p className="text-sm text-default-500">
                  {ledger === HOUSEHOLD
                    ? <>No contribution lines yet. Add one per person (&quot;Contribution&quot;) so the budget knows what comes in.</>
                    : <>No income lines yet. Add what comes in (pay) so the budget knows what there is to spend.</>}
                  {ledger !== ALL_LEDGERS && (
                    <Button size="sm" variant="light" color="primary" className="ml-2" onPress={() => setDraft(emptyDraft(newFrom, { kind: "INCOME", ledger }))}>
                      {ledger === HOUSEHOLD ? "Add contribution" : "Add income"}
                    </Button>
                  )}
                </p>
              ) : (
                view.incomeViews.map((v) => {
                  const measured = bucketCategories(v.line);
                  const use = uses.get(v.line.seriesId);
                  // What the person's contribution is made of. Paid directly goes by funding
                  // source to the line naming it; transfers, deposits and the rest of it are on
                  // their default line (no categories, else marked default; else their first line).
                  const all = ledger === HOUSEHOLD ? view.contributionParts?.get(v.line.personId ?? "") : undefined;
                  // Every line of theirs, shown or not: one hidden by Include still owns what it was paid for.
                  const peers = fullView.incomeViews.filter((x) => x.line.personId === v.line.personId).map((x) => x.line);
                  const defaultLine = peers.find((l) => !bucketCategories(l).length) ?? peers.find((l) => l.fundingDefault) ?? peers[0];
                  const onDefault = defaultLine === v.line;
                  const direct = all ? (all.paidDirectlyBy ? paidDirectlyOnLine(v.line, peers, Object.entries(all.paidDirectlyBy)) : onDefault ? all.paidDirectly : 0) : 0;
                  const partText = all
                    ? [
                        onDefault && Math.abs(all.transfers) >= 0.01 ? `transfers ${fmtCurrency(all.transfers)}` : null,
                        Math.abs(direct) >= 0.01 ? `paid directly ${fmtCurrency(direct)}` : null,
                        onDefault && Math.abs(all.other) >= 0.01 ? `deposits ${fmtCurrency(all.other)}` : null,
                        onDefault && Math.abs(all.fromJoint) >= 0.01 ? `less ${fmtCurrency(all.fromJoint)} of theirs paid from joint` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "";
                  return (
                    <PlanRow
                      key={v.line.id}
                      v={v}
                      spread={spreadNote(v.line, range)}
                      tag={
                        <span className="flex flex-wrap items-center gap-2">
                          <PersonChip personId={v.line.personId} people={refs.people} />
                          {measured.length > 0 && <span className="text-xs text-default-500">counts {measured.join(", ")}{v.line.fundingDefault ? " · default" : ""}</span>}
                          {use && (
                            <span className="text-xs text-default-500 w-full" title="What the lines naming this one in Paid for by budgeted and spent this period, and what's left of what came in on it">
                              {fundingUseText(use, v.spent)}
                            </span>
                          )}
                          {partText && (
                            <span className="text-xs text-default-500" title="What they sent: transfers from their accounts into joint, household spending paid from their accounts, contribution or pay deposits into joint naming them, less their own spending paid with household money">
                              {partText}
                            </span>
                          )}
                        </span>
                      }
                      onEdit={() => setDraft(draftFromLine(v.line, newFrom))}
                      onEnd={() => endSeries(v.line.seriesId, v.line.name)}
                    />
                  );
                })
              )}
              {(() => {
                // Lines the Include filter hides still take their share of what came in: say so.
                const shown = new Set(view.incomeViews.map((v) => v.line.id));
                const hidden = fullView.incomeViews.filter((v) => !shown.has(v.line.id) && Math.abs(v.spent) >= 0.01);
                if (!hidden.length) return null;
                return (
                  <p className="text-xs text-default-500">
                    Not shown (Include): {hidden.map((v) => `${v.line.name} ${fmtCurrency(v.spent)}`).join(" · ")}
                  </p>
                );
              })()}
            </CardBody>
          </Card>

          {/* A person's own budget: what they put into the household. */}
          {view.toHousehold && (
            <Card>
              <CardHeader className="font-semibold flex justify-between">
                <span>To the household</span>
                <Button size="sm" variant="light" color="primary" onPress={() => setLedger(HOUSEHOLD)}>
                  Household budget
                </Button>
              </CardHeader>
              <CardBody className="gap-2 pt-0">
                {view.toHousehold.planned > 0 ? (
                  <>
                    <BudgetBar spent={Math.max(0, view.toHousehold.sent)} budgeted={view.toHousehold.planned} income />
                    <p className="text-sm">
                      <Money value={view.toHousehold.sent} /> <span className="text-default-400">of</span> <Money value={view.toHousehold.planned} cents={false} /> planned
                    </p>
                  </>
                ) : (
                  <p className="text-sm">
                    <Money value={view.toHousehold.sent} /> so far
                  </p>
                )}
                <p className="text-xs text-default-500">
                  Transfers into the joint account plus household spending {whose} paid from their own accounts. The plan is {whose}&apos;s contribution line in the household budget.
                </p>
              </CardBody>
            </Card>
          )}

          {/* Savings */}
          <Card>
            <CardHeader className="font-semibold">Savings</CardHeader>
            <CardBody className="gap-3 pt-0">
              {view.savingsViews.length === 0 ? (
                <p className="text-sm text-default-500">
                  No savings lines. Add one to plan what you keep each period: on accounts (savings, brokerage) it&apos;s measured by how much their balances grew.
                  <Button size="sm" variant="light" color="primary" className="ml-2" isDisabled={ledger === ALL_LEDGERS} onPress={() => setDraft(emptyDraft(newFrom, { kind: "SAVINGS", ledger }))}>
                    Add savings
                  </Button>
                </p>
              ) : (
                view.savingsViews.map((v) => (
                  <PlanRow
                    key={v.line.id}
                    v={v}
                    spread={spreadNote(v.line, range)}
                    tag={
                      <span className="text-xs text-default-400">
                        {savingsAccounts(v.line).length
                          ? savingsAccounts(v.line).map((id) => refs.accounts.find((a) => a.id === id)?.name ?? "?").join(", ") + " · balance change"
                          : "Keep: what's left"}
                      </span>
                    }
                    onEdit={() => setDraft(draftFromLine(v.line, newFrom))}
                    onEnd={() => endSeries(v.line.seriesId, v.line.name)}
                  />
                ))
              )}
            </CardBody>
          </Card>

          {/* Spending lines */}
          <Card>
            <CardHeader className="font-semibold flex justify-between">
              <span>Spending</span>
              {elapsed != null && <span className="text-xs text-default-500 font-normal">{Math.round(elapsed * 100)}% of the period gone</span>}
            </CardHeader>
            <CardBody className="pt-0">
              {view.expenseViews.length === 0 ? (
                <EmptyState title="No spending lines for this period">
                  Add one, or{" "}
                  <Button size="sm" variant="light" color="primary" isLoading={seeding} isDisabled={ledger === ALL_LEDGERS} onPress={startFromHistory}>
                    start from history
                  </Button>
                </EmptyState>
              ) : (
                <div className="flex flex-col divide-y divide-default-100">
                  <div className="hidden md:grid grid-cols-[1fr_6rem_6rem_6rem_10rem_6rem_4rem] gap-2 text-xs text-default-500 pb-2">
                    <span>Line</span>
                    <span className="text-right">Budgeted</span>
                    <span className="text-right">Scheduled</span>
                    <span className="text-right">Spent</span>
                    <span>Pace</span>
                    <span className="text-right">Left</span>
                    <span />
                  </div>
                  {view.expenseViews.map((v) => (
                    <ExpenseRow
                      key={v.line.id}
                      v={v}
                      spread={spreadNote(v.line, range)}
                      share={view.allocated > 0 ? v.budgeted / view.allocated : null}
                      open={expanded === v.line.seriesId}
                      onToggle={() => setExpanded(expanded === v.line.seriesId ? null : v.line.seriesId)}
                      list={
                        expanded !== v.line.seriesId
                          ? null
                          : isCatchAllLine(v.line)
                            ? txList(uncoveredTransactions(txsOf(v.line.ledger), range, coveredIn(v.line.ledger)))
                            : txList(
                                budgetTransactions(txsOf(v.line.ledger), range, bucketCategories(v.line), { except: otherCats(v.line.ledger, bucketCategories(v.line)) }),
                                txHref(bucketCategories(v.line), range, { ledger: v.line.ledger?.trim() || HOUSEHOLD, except: otherCats(v.line.ledger, bucketCategories(v.line)) }),
                              )
                      }
                      owner={ledger === ALL_LEDGERS ? ledgerLabel(v.line.ledger, refs.people) : undefined}
                      elsewhere={
                        ledger === ALL_LEDGERS
                          ? []
                          : schedulesInOtherBudgets(bucketCategories(v.line), v.line.ledger ?? HOUSEHOLD, schedules, (id) => {
                              const a = refs.accounts.find((x) => x.id === id);
                              return a ? accountLedger(a) : undefined;
                            }).map((r) => ({ description: r.description ?? "A schedule", countsIn: ledgerLabel(r.countsIn, refs.people) }))
                      }
                      onEdit={() => setDraft(draftFromLine(v.line, newFrom))}
                      onEnd={() => endSeries(v.line.seriesId, v.line.name)}
                    />
                  ))}
                </div>
              )}
            </CardBody>
          </Card>

          {/* One amount for a stretch of dates */}
          {view.spanViews.length > 0 && (
            <Card>
              <CardHeader className="font-semibold flex flex-col items-start gap-0.5">
                <span>For a stretch of dates</span>
                <span className="text-xs text-default-500 font-normal">Everything spent over each line&apos;s dates, against one amount. This period&apos;s totals count what was left of it when the period started, spread evenly over the days to its end.</span>
              </CardHeader>
              <CardBody className="pt-0">
                <div className="flex flex-col divide-y divide-default-100">
                  {view.spanViews.map((v) => (
                    <SpanRow
                      key={v.line.id}
                      v={v}
                      open={expanded === v.line.seriesId}
                      onToggle={() => setExpanded(expanded === v.line.seriesId ? null : v.line.seriesId)}
                      list={
                        expanded === v.line.seriesId
                          ? txList(
                              budgetTransactions(txsOf(v.line.ledger), spanRange(v.line), bucketCategories(v.line)),
                              txHref(bucketCategories(v.line), spanRange(v.line), { ledger: v.line.ledger?.trim() || HOUSEHOLD }),
                            )
                          : null
                      }
                      owner={ledger === ALL_LEDGERS ? ledgerLabel(v.line.ledger, refs.people) : undefined}
                      onEdit={() => setDraft(draftFromLine(v.line, newFrom))}
                    />
                  ))}
                </div>
              </CardBody>
            </Card>
          )}

          {/* Not budgeted */}
          {view.unassigned.length > 0 && (
            <Card>
              <CardHeader className="font-semibold flex flex-wrap gap-2 justify-between">
                <span>Not budgeted</span>
                <SearchSelect
                  size="sm"
                  aria-label="Add to line"
                  placeholder="Add to: new line"
                  className="w-56"
                  value={pickTarget}
                  onChange={(v) => setPickTarget(v)}
                  options={view.expenseViews.map((v) => ({ key: v.line.seriesId, label: v.line.name }))}
                />
              </CardHeader>
              <CardBody className="pt-0 gap-1">
                <p className="text-xs text-default-500 mb-1">
                  Spending in categories no line covers. Open one to see its transactions and recategorize them, or pick a line above (or none for a new one), then add.
                </p>
                {view.unassigned.map((u) => {
                  const key = `unbudgeted:${u.category}`;
                  const open = expanded === key;
                  return (
                    <div key={u.category} className="py-1">
                      <div className="flex items-center justify-between text-sm gap-2">
                        <button type="button" className="text-left flex items-center gap-1 min-w-0" onClick={() => setExpanded(open ? null : key)}>
                          {open ? <FaChevronUp className="text-xs shrink-0" /> : <FaChevronDown className="text-xs shrink-0" />}
                          <span className="truncate">{u.category}</span>
                        </button>
                        <span className="flex items-center gap-3">
                          <Money value={u.spent} />
                          <Button size="sm" variant="flat" onPress={() => addToLine(u.category)}>
                            Add to line…
                          </Button>
                        </span>
                      </div>
                      {open && <div className="mt-2 ml-4 mb-2">{txList(budgetTransactions(ledger === ALL_LEDGERS ? txs : txsOf(ledger), range, [u.category], { exact: true }), txHref([u.category], range, { exact: true }))}</div>}
                    </div>
                  );
                })}
              </CardBody>
            </Card>
          )}

          {/* Seed from history */}
          {ledger !== ALL_LEDGERS && <Card>
            <CardHeader className="font-semibold flex justify-between">
              <span>Start from history</span>
              <Button size="sm" variant="flat" startContent={<FaHistory />} isLoading={seeding} onPress={startFromHistory}>
                {seeds ? "Refresh" : "Look at the last 3 months"}
              </Button>
            </CardHeader>
            {seeds && (
              <CardBody className="pt-0 gap-1">
                {seeds.length === 0 ? (
                  <p className="text-sm text-default-500">No spending in the last 3 complete months.</p>
                ) : (
                  <>
                    <p className="text-xs text-default-500 mb-1">Median month per category. Volatile ones swing a lot; one number won&apos;t describe them well.</p>
                    {seeds.map((s) => (
                      <div key={s.category} className="flex items-center justify-between text-sm py-1 gap-2">
                        <span className="flex items-center gap-2">
                          {s.category}
                          {s.volatility > 1 && (
                            <Chip size="sm" variant="flat" color="warning">
                              volatile
                            </Chip>
                          )}
                        </span>
                        <span className="flex items-center gap-3">
                          <span className="text-xs text-default-400 tabular-nums hidden sm:inline">
                            {s.monthly.map((m) => fmtCurrency(m, { cents: false })).join(" · ")}
                          </span>
                          <Money value={s.median} cents={false} />
                          <Button size="sm" variant="flat" onPress={() => setDraft(emptyDraft(newFrom, { name: s.category, categories: [s.category], amount: String(Math.ceil(s.median / 10) * 10), ledger }))}>
                            Budget it
                          </Button>
                        </span>
                      </div>
                    ))}
                  </>
                )}
              </CardBody>
            )}
          </Card>}

          {/* Inventory */}
          <Card>
            <CardHeader className="font-semibold">All budgets</CardHeader>
            <CardBody className="pt-0 gap-2">
              {series.length === 0 ? (
                <p className="text-sm text-default-500">None yet.</p>
              ) : (
                series.map((s) => (
                  <details key={s.seriesId} className="text-sm">
                    <summary className="cursor-pointer flex flex-wrap items-center gap-2 py-1">
                      <span className="font-medium">{s.name}</span>
                      <Chip size="sm" variant="flat">
                        {s.kind === "INCOME" ? ((s.latest.ledger?.trim() || HOUSEHOLD) === HOUSEHOLD ? "Contribution" : "Income") : s.kind === "SAVINGS" ? "Savings" : "Spending"}
                      </Chip>
                      {ledger === ALL_LEDGERS && (
                        <Chip size="sm" variant="flat" color="secondary">
                          {ledgerLabel(s.latest.ledger, refs.people)}
                        </Chip>
                      )}
                      {s.liveNow && (
                        <Chip size="sm" color="success" variant="flat">
                          in force
                        </Chip>
                      )}
                      {s.startsOn && (
                        <Chip size="sm" color="primary" variant="flat">
                          starts {fmtDate(s.startsOn, { month: "short", day: "numeric", year: "numeric" })}
                        </Chip>
                      )}
                      {s.changesOn && (
                        <Chip size="sm" color="primary" variant="flat">
                          changes {fmtDate(s.changesOn, { month: "short", day: "numeric", year: "numeric" })}
                        </Chip>
                      )}
                      {s.endedOn && (
                        <Chip size="sm" variant="flat">
                          ended {fmtDate(s.endedOn, { month: "short", day: "numeric", year: "numeric" })}
                        </Chip>
                      )}
                      <span className="text-default-500">
                        {fmtCurrency(s.latest.amount, { cents: false })} / {BUDGET_PERIOD_LABELS[(s.latest.period ?? "MONTHLY") as BudgetPeriod].toLowerCase()}
                      </span>
                    </summary>
                    <div className="pl-4 py-1 flex flex-col gap-1 text-default-600">
                      {s.versions.map((v) => (
                        <div key={v.id} className="flex flex-wrap items-center gap-x-3">
                          <span className="tabular-nums">
                            {fmtDate(v.effectiveFrom, { month: "short", day: "numeric", year: "numeric" })} → {v.effectiveTo ? fmtDate(v.effectiveTo, { month: "short", day: "numeric", year: "numeric" }) : "open"}
                          </span>
                          <Money value={v.amount} cents={false} />
                          {s.kind === "EXPENSE" && <span className="text-default-400">{bucketCategories(v).join(", ")}</span>}
                          {v.label && <span className="italic">“{v.label}”</span>}
                          <span className="flex gap-1">
                            <Button size="sm" isIconOnly variant="light" aria-label="Edit this version" onPress={() => setDraft(draftFromLine(v, newFrom, "correct"))}>
                              <FaPen />
                            </Button>
                            <Button
                              size="sm"
                              isIconOnly
                              variant="light"
                              color="danger"
                              aria-label={s.versions.length < 2 ? "Delete this line" : "Remove this version"}
                              title={s.versions.length < 2 ? "Delete this line" : "Remove this version"}
                              onPress={() => removeVersion(s.seriesId, v, s.versions.length < 2)}
                            >
                              <FaTrash />
                            </Button>
                          </span>
                        </div>
                      ))}
                      <div className="flex gap-2 pt-1">
                        <Button size="sm" variant="flat" startContent={<FaPen />} onPress={() => setDraft(draftFromLine(s.latest, s.startsOn ?? newFrom, "range"))}>
                          New period
                        </Button>
                        {!s.endedOn && (
                          <Button size="sm" variant="flat" color="danger" startContent={<FaStop />} onPress={() => endSeries(s.seriesId, s.name)}>
                            End
                          </Button>
                        )}
                      </div>
                    </div>
                  </details>
                ))
              )}
            </CardBody>
          </Card>
        </div>
      )}

      <BudgetLineModal
        draft={draft}
        categories={refs.categories}
        people={refs.people}
        accounts={refs.accounts}
        fundingLines={fundingLines}
        onClose={() => setDraft(null)}
        onSaved={() => {
          setDraft(null);
          refs.reload();
          load();
        }}
      />
      <FinanceCategoryManager
        isOpen={categoriesOpen}
        onClose={() => setCategoriesOpen(false)}
        onChanged={async () => {
          await refs.reload();
          await load();
        }}
      />
    </FinanceShell>
  );
}

function Stat({ label, value, sub, href }: { label: string; value: number; sub?: React.ReactNode; href?: string }) {
  const body = (
    <CardBody className="gap-0.5">
      <span className="text-xs text-default-500">{label}</span>
      <Money value={value} cents={false} className="text-xl font-semibold" />
      {sub && <span className="text-xs text-default-500">{sub}</span>}
      {href && <span className="text-xs text-primary mt-0.5">See the transactions ›</span>}
    </CardBody>
  );
  return href ? (
    <Card as={NextLink} href={href} isPressable className="text-left">
      {body}
    </Card>
  ) : (
    <Card>{body}</Card>
  );
}

/** Received against planned: what's still to come (or short, once the period is over), or the surplus. */
function IncomeGap({ planned, received, inProgress }: { planned: number; received: number; inProgress: boolean }) {
  const gap = Math.round((received - planned) * 100) / 100;
  return (
    <>
      received <Money value={received} />
      {gap < 0 && <span className={inProgress ? "" : "text-danger-600"}> · {fmtCurrency(-gap)} {inProgress ? "still to come" : "short"}</span>}
      {gap > 0 && <span className="text-success-600"> · {fmtCurrency(gap)} more than planned</span>}
    </>
  );
}

function LineActions({ onEdit, onEnd }: { line: BudgetLine; onEdit: () => void; onEnd: () => void }) {
  return (
    <span className="flex gap-1">
      <Button size="sm" isIconOnly variant="light" aria-label="Change" onPress={onEdit}>
        <FaPen />
      </Button>
      <Button size="sm" isIconOnly variant="light" aria-label="End" onPress={onEnd}>
        <FaStop />
      </Button>
    </span>
  );
}

/**
 * A contribution or savings line: its name with the person / account, what
 * came in of what's planned, and the bar. Stacks on phones.
 */
function PlanRow({ v, tag, spread, onEdit, onEnd }: { v: BudgetLineView; tag: React.ReactNode; spread?: string | null; onEdit: () => void; onEnd: () => void }) {
  const period = (v.line.period ?? "MONTHLY") as BudgetPeriod;
  return (
    <div className="flex flex-col gap-1.5 md:grid md:grid-cols-[16rem_1fr_12rem_4rem] md:items-center md:gap-3">
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="min-w-0">
          <div className="text-sm font-medium truncate">
            {v.line.name}
            {period !== "MONTHLY" && <span className="text-xs text-default-400 font-normal ml-1">· {BUDGET_PERIOD_LABELS[period].toLowerCase()}</span>}
          </div>
          <div className="mt-0.5">{tag}</div>
          {spread && <div className="text-xs text-default-400 mt-0.5">This period: {spread}</div>}
          <NotesText content={v.line.notes} clamp className="text-xs mt-0.5" />
        </div>
        <span className="md:hidden">
          <LineActions line={v.line} onEdit={onEdit} onEnd={onEnd} />
        </span>
      </div>
      <div className="md:order-none order-2">
        <BudgetBar spent={Math.max(0, v.spent)} budgeted={v.budgeted} income />
      </div>
      <div className="text-sm md:text-right tabular-nums order-1 md:order-none">
        <Money value={v.spent} /> <span className="text-default-400">of</span> <Money value={v.budgeted} cents={false} />
      </div>
      <span className="hidden md:block">
        <LineActions line={v.line} onEdit={onEdit} onEnd={onEnd} />
      </span>
    </div>
  );
}

function ExpenseRow({
  v,
  open,
  onToggle,
  list,
  onEdit,
  onEnd,
  share,
  owner,
  elsewhere = [],
  spread,
}: {
  v: BudgetLineView;
  /** spreadNote: its amount spread over this shorter period. */
  spread?: string | null;
  /** Schedules this line covers that count in another budget (schedulesInOtherBudgets). */
  elsewhere?: Array<{ description: string; countsIn: string }>;
  /** Whose budget, on the Everything view. */
  owner?: string;
  /** This line's budget as a fraction of all spending lines (null when there's no total). */
  share: number | null;
  open: boolean;
  onToggle: () => void;
  /** Its transactions (BudgetTxList), when open. */
  list: React.ReactNode;
  onEdit: () => void;
  onEnd: () => void;
}) {
  const cats = bucketCategories(v.line);
  const schedHref = scheduledHref(v.line.ledger, cats);
  const shareText = share != null ? `${share < 0.01 && share > 0 ? "<1" : Math.round(share * 100)}% of total` : null;
  const paceText = v.pace != null && v.elapsed < 1 ? `${v.pace.toFixed(1)}× pace` : null;
  const paceClass = v.status === "over" ? "text-danger-500" : "text-default-400";
  const leftText = v.budgeted > 0 ? `${Math.round((Math.abs(v.remaining) / v.budgeted) * 100)}% ${v.remaining < 0 ? "over" : "left"}` : null;
  const leftClass = v.remaining < 0 ? "text-danger-500" : "text-default-400";
  const title = (
    <button type="button" className="text-left min-w-0" onClick={onToggle}>
      <span className="font-medium flex items-center gap-1">
        {open ? <FaChevronUp className="text-xs shrink-0" /> : <FaChevronDown className="text-xs shrink-0" />}
        <span className="truncate">{v.line.name}</span>
        {v.status === "over" && (
          <Chip size="sm" color="danger" variant="flat" className="ml-1 shrink-0">
            ahead of pace
          </Chip>
        )}
      </span>
      {owner && <span className="block text-xs text-secondary-600">{owner}</span>}
      {!cats.length ? (
        <span className="block text-xs text-default-400 truncate">Everything no other line covers</span>
      ) : (
        (cats.length > 1 || cats[0] !== v.line.name) && <span className="block text-xs text-default-400 truncate">{cats.join(", ")}</span>
      )}
    </button>
  );
  const titleWithNotes = (
    <div className="min-w-0">
      {title}
      {spread && <span className="block text-xs text-default-400">This period: {spread}</span>}
      <NotesText content={v.line.notes} clamp className="text-xs mt-0.5" />
    </div>
  );
  return (
    <div className="py-3 md:py-2">
      {/* Phone: name, spent of budgeted, bar, then the details on one line. */}
      <div className="md:hidden flex flex-col gap-1.5 text-sm">
        <div className="flex items-start justify-between gap-2">
          {titleWithNotes}
          <LineActions line={v.line} onEdit={onEdit} onEnd={onEnd} />
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="tabular-nums">
            <Money value={v.spent} /> <span className="text-default-400">of</span> <Money value={v.budgeted} cents={false} />
          </span>
          <span className="tabular-nums text-right">
            <Money value={v.remaining} cents={false} className={v.remaining < 0 ? "text-danger-600" : ""} />
            {leftText && <span className={`text-xs ml-1 ${leftClass}`}>{leftText}</span>}
          </span>
        </div>
        <BudgetBar spent={v.spent} budgeted={v.budgeted} elapsed={v.elapsed} />
        <div className="flex flex-wrap gap-x-3 text-xs text-default-400">
          {paceText && <span className={paceClass}>{paceText}</span>}
          {shareText && <span>{shareText}</span>}
          {v.committed > 0 && (
            <NextLink href={schedHref} className="hover:underline" title="See these scheduled payments">
              <Money value={v.committed} cents={false} /> scheduled
            </NextLink>
          )}
        </div>
      </div>

      {/* Wider screens: one row per line under the column headers. */}
      <div className="hidden md:grid grid-cols-[1fr_6rem_6rem_6rem_10rem_6rem_4rem] gap-2 items-center text-sm">
        {titleWithNotes}
        <span className="text-right">
          <Money value={v.budgeted} cents={false} />
          {shareText && <span className="block text-xs text-default-400">{shareText}</span>}
        </span>
        <span className="text-right text-default-500">
          {v.committed ? (
            <NextLink href={schedHref} className="hover:underline" title="See these scheduled payments">
              <Money value={v.committed} cents={false} />
            </NextLink>
          ) : (
            "—"
          )}
        </span>
        <span className="text-right">
          <Money value={v.spent} />
          {paceText && (
            <span className={`block text-xs ${paceClass}`} title="Spent vs what the budget expects by today">
              {paceText}
            </span>
          )}
        </span>
        <BudgetBar spent={v.spent} budgeted={v.budgeted} elapsed={v.elapsed} />
        <span className="text-right">
          <Money value={v.remaining} className={v.remaining < 0 ? "text-danger-600" : ""} />
          {leftText && <span className={`block text-xs ${leftClass}`}>{leftText}</span>}
        </span>
        <LineActions line={v.line} onEdit={onEdit} onEnd={onEnd} />
      </div>
      {elsewhere.length > 0 && (
        <NextLink href={scheduledHref(null, cats, { anyBudget: true })} className="block text-xs text-warning-600 mt-1 ml-5 hover:underline">
          {elsewhere.map((e) => `${e.description} (${e.countsIn}'s budget)`).join(", ")} {elsewhere.length === 1 ? "is" : "are"} scheduled for this but count in another budget: set
          &ldquo;Counts in&rdquo; on {elsewhere.length === 1 ? "it" : "them"} to show here.
        </NextLink>
      )}
      {open && <div className="mt-2 ml-4">{list}</div>}
    </div>
  );
}

function SpanRow({ v, open, onToggle, list, onEdit, owner }: { v: BudgetLineView; open: boolean; onToggle: () => void; list: React.ReactNode; onEdit: () => void; owner?: string }) {
  const cats = bucketCategories(v.line);
  const d = (iso?: string | null) => (iso ? fmtDate(iso, { month: "short", day: "numeric", year: "numeric" }) : "?");
  return (
    <div className="py-3 text-sm flex flex-col gap-1.5">
      <div className="flex items-start justify-between gap-2">
        <button type="button" className="text-left min-w-0" onClick={onToggle}>
          <span className="font-medium flex items-center gap-1">
            {open ? <FaChevronUp className="text-xs shrink-0" /> : <FaChevronDown className="text-xs shrink-0" />}
            <span className="truncate">{v.line.name}</span>
            {v.status === "over" && (
              <Chip size="sm" color="danger" variant="flat" className="ml-1 shrink-0">
                over
              </Chip>
            )}
          </span>
          {owner && <span className="block text-xs text-secondary-600">{owner}</span>}
          <span className="block text-xs text-default-400 truncate">
            {d(spanRange(v.line).fromIso)} – {d(spanRange(v.line).toIso)}
            {(cats.length > 1 || cats[0] !== v.line.name) && ` · ${cats.join(", ")}`}
          </span>
        </button>
        <Button isIconOnly size="sm" variant="light" aria-label="Edit" onPress={onEdit}>
          <FaPen className="text-xs" />
        </Button>
      </div>
      <NotesText content={v.line.notes} clamp className="text-xs" />
      <div className="flex items-baseline justify-between gap-2">
        <span className="tabular-nums">
          <Money value={v.spent} /> <span className="text-default-400">of</span> <Money value={v.budgeted} cents={false} />
        </span>
        <span className="tabular-nums text-right">
          <Money value={v.remaining} cents={false} className={v.remaining < 0 ? "text-danger-600" : ""} />
          <span className="text-xs ml-1 text-default-400">{v.remaining < 0 ? "over" : "left"}</span>
        </span>
      </div>
      <BudgetBar spent={v.spent} budgeted={v.budgeted} />
      {v.inWindow && v.inWindow.budgeted !== v.budgeted && (
        <span className="text-xs text-default-400">
          This period: {spanSpreadNote(v.inWindow, d) ?? <><Money value={v.inWindow.budgeted} cents={false} /> left when it started</>} · <Money value={v.inWindow.spent} /> spent in it
        </span>
      )}
      {open && <div className="mt-1 ml-4">{list}</div>}
    </div>
  );
}
