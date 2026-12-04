"use client";

// Create / change a budget line (EXPENSE bucket of categories, a member's
// INCOME contribution, or SAVINGS into an account). Saves through
// save_finance_budget, which versions the line. Opened on a version, it
// either corrects that version in place, or sets the line from a date
// (optionally until a date); the versions around the range are trimmed or
// split so the rest of the history keeps its amounts.

import React, { useEffect, useState } from "react";
import { Button } from "@heroui/button";
import { Input } from "@heroui/input";
import { Checkbox } from "@heroui/checkbox";
import { Select, SelectItem } from "@heroui/select";
import { Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/modal";
import { addToast } from "@heroui/react";

import { financeClient } from "@/components/finance/client";
import type { PersonLite } from "@/components/finance/ui";
import { callOp } from "@/lib/ops-client";
import { BUDGET_PERIODS, BUDGET_PERIOD_LABELS, bucketCategories, budgetKind, isSpanLine, savingsAccounts, type BudgetLine, type BudgetPeriod } from "@/lib/finance/budget";
import { fmtDate } from "@/lib/finance/dates";
import { HOUSEHOLD, ledgerLabel } from "@/lib/finance/ledger";
import { SearchMultiSelect } from "@/components/search-select";
import { NotesField } from "@/components/notes-field";
import { isIncomeCategory } from "@/lib/finance/categories";
import { EndDateInput, endsBeforeStart } from "@/components/clear-field-button";

/** A savings line with no account: what's kept in the budget (RSUs held, cash left over). */
const KEEP = "__keep__";
const DEFAULT_FUNDING = "__default__";

export type BudgetDraft = {
  seriesId?: string;
  /** The version this was opened on (an existing line only). */
  version?: { id: string; from: string | null; to: string | null };
  /** correct: edit that version in place. range: set the line from effectiveFrom to effectiveTo. */
  mode: "correct" | "range";
  kind: "INCOME" | "SAVINGS" | "EXPENSE";
  name: string;
  categories: string[];
  personId: string;
  /** SAVINGS: KEEP for a Keep line (what's left); otherwise the accounts are accountIds. */
  accountId: string;
  /** SAVINGS: the accounts it measures (balance change), brokerage included. */
  accountIds: string[];
  amount: string;
  period: BudgetPeriod;
  effectiveFrom: string;
  /** "" = until the next version starts (later versions keep theirs). */
  effectiveTo: string;
  label: string;
  notes: string;
  /** Whose budget: "household" or a person id (lib/finance/ledger.ts). */
  ledger: string;
  /** Spending / savings: the income / contribution line (seriesId) that pays for it ("" = the default). */
  fundedBy: string;
  /** Contribution / income line with Counts only categories: also the person's default. */
  fundingDefault: boolean;
};

/**
 * A draft opened on a version. `mode` defaults to correcting it when it
 * starts on or after `effectiveFrom` (nothing before it to keep), else to a
 * change from `effectiveFrom`.
 */
export function draftFromLine(line: BudgetLine, effectiveFrom: string, mode?: BudgetDraft["mode"]): BudgetDraft {
  // A line for a stretch of dates is one amount for those dates: edit it with
  // its own dates (exactly a version's dates corrects it in place), never
  // split it from a date.
  const span = isSpanLine(line) && !mode;
  return {
    seriesId: line.seriesId,
    version: { id: line.id, from: line.effectiveFrom ?? null, to: line.effectiveTo ?? null },
    mode: span ? "range" : mode ?? ((line.effectiveFrom ?? "") >= effectiveFrom ? "correct" : "range"),
    kind: budgetKind(line),
    name: line.name,
    categories: bucketCategories(line),
    personId: line.personId ?? "",
    accountId: budgetKind(line) === "SAVINGS" && !savingsAccounts(line).length ? KEEP : "",
    accountIds: savingsAccounts(line),
    amount: String(line.amount ?? ""),
    period: (line.period ?? "MONTHLY") as BudgetPeriod,
    effectiveFrom: span ? line.effectiveFrom! : effectiveFrom,
    effectiveTo: span ? line.effectiveTo! : "",
    label: "",
    notes: line.notes ?? "",
    ledger: line.ledger?.trim() || HOUSEHOLD,
    fundedBy: line.fundedBy?.trim() ?? "",
    fundingDefault: !!line.fundingDefault,
  };
}

export function emptyDraft(effectiveFrom: string, patch: Partial<BudgetDraft> = {}): BudgetDraft {
  return { mode: "range", effectiveTo: "", kind: "EXPENSE", name: "", categories: [], personId: "", accountId: "", accountIds: [], amount: "", period: "MONTHLY", effectiveFrom, label: "", notes: "", ledger: HOUSEHOLD, fundedBy: "", fundingDefault: false, ...patch };
}

function rangeText(from: string | null, to: string | null): string {
  const f = (iso: string | null) => (iso ? fmtDate(iso, { month: "short", day: "numeric", year: "numeric" }) : "?");
  return `${f(from)} → ${to ? f(to) : "open"}`;
}

export function BudgetLineModal({
  draft,
  categories,
  people,
  accounts = [],
  fundingLines = [],
  onClose,
  onSaved,
}: {
  draft: BudgetDraft | null;
  categories: string[];
  people: PersonLite[];
  accounts?: { id: string; name: string; type?: string | null; active?: boolean | null }[];
  /** Income / contribution lines a line can be paid for by (every budget; filtered to the draft's). */
  fundingLines?: { seriesId: string; name: string; ledger: string; personId?: string | null }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [d, setD] = useState<BudgetDraft | null>(draft);
  const [extraCat, setExtraCat] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => setD(draft), [draft]);

  if (!d) return null;
  const set = (patch: Partial<BudgetDraft>) => setD({ ...d, ...patch });
  const catOptions = [...new Set([...categories, ...d.categories])].sort((a, b) => a.localeCompare(b));
  const editing = !!d.seriesId;
  const personal = d.ledger !== HOUSEHOLD;
  const whose = ledgerLabel(d.ledger, people);
  // What can pay for a line: this budget's income / contribution lines (and an older line's income category).
  const payers = [
    ...fundingLines
      .filter((l) => l.ledger === d.ledger && l.seriesId !== d.seriesId)
      .map((l) => {
        const who = !personal && l.personId ? people.find((p) => p.id === l.personId)?.name : null;
        return { key: l.seriesId, label: who && !l.name.toLowerCase().includes(who.toLowerCase()) ? `${l.name} (${who})` : l.name };
      }),
    ...(d.fundedBy && !fundingLines.some((l) => l.seriesId === d.fundedBy) ? [{ key: d.fundedBy, label: d.fundedBy }] : []),
  ];

  async function save() {
    if (!d) return;
    const amount = Number(d.amount);
    if (!Number.isFinite(amount) || amount <= 0) return addToast({ title: "Enter an amount", color: "warning" });
    if (d.kind === "SAVINGS" && d.accountId !== KEEP && !d.accountIds.length) return addToast({ title: "Pick the accounts, or Keep (no account)", color: "warning" });
    if (d.kind === "EXPENSE" && d.categories.length && d.categories.every(isIncomeCategory)) {
      return addToast({ title: "Those are income categories", description: "Make this an Income line, with them under “Counts only”.", color: "warning" });
    }
    const correcting = d.mode === "correct" && !!d.version;
    if (!correcting && d.effectiveTo && d.effectiveTo < d.effectiveFrom) return addToast({ title: "The end date is before the start", color: "warning" });
    setSaving(true);
    const r = await callOp(financeClient, "save_finance_budget", {
      ...(d.seriesId ? { seriesId: d.seriesId } : {}),
      kind: d.kind,
      name: d.name.trim() || undefined,
      ...(d.kind === "EXPENSE"
        ? { categories: d.categories }
        : d.kind === "SAVINGS"
          ? { accountIds: d.accountId === KEEP ? [] : d.accountIds }
          : { categories: d.categories.filter(isIncomeCategory), ...(personal ? {} : { personId: d.personId || undefined }), fundingDefault: d.fundingDefault && d.categories.some(isIncomeCategory) }),
      ...(d.kind !== "INCOME" ? { fundedBy: d.fundedBy || null } : {}),
      ledger: d.ledger,
      amount,
      period: d.period,
      ...(correcting
        ? { versionId: d.version!.id }
        : { effectiveFrom: d.effectiveFrom, ...(d.effectiveTo ? { effectiveTo: d.effectiveTo } : {}) }),
      ...(d.label.trim() ? { label: d.label.trim() } : {}),
      // Empty clears them on an existing line.
      ...(d.notes.trim() ? { notes: d.notes.trim() } : d.seriesId ? { notes: null } : {}),
    });
    setSaving(false);
    if ("error" in r) return addToast({ title: "Couldn't save the budget", description: r.error, color: "danger" });
    addToast({ title: `Budget ${r.result.action}`, color: "success" });
    onSaved();
  }

  return (
    <Modal isOpen onClose={onClose} size="lg" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-0.5">
          <span>{editing ? `Change “${d.name}”` : "New budget line"}</span>
          <span className="text-xs font-normal text-default-500">{personal ? `${whose}'s own budget` : "Household budget"}</span>
        </ModalHeader>
        <ModalBody className="gap-3">
          <Select
            label="Kind"
            selectedKeys={new Set([d.kind])}
            // Changing a line's kind is a correction of it in place (a spending line meant as income).
            isDisabled={editing && d.mode !== "correct"}
            description={editing && d.mode === "correct" ? "Correcting this version: its kind can change too." : undefined}
            onSelectionChange={(k) => set({ kind: (Array.from(k as Set<string>)[0] as BudgetDraft["kind"]) ?? "EXPENSE" })}
          >
            <SelectItem key="EXPENSE">Spending (categories)</SelectItem>
            <SelectItem key="INCOME">{personal ? "Income (paychecks and other money in)" : "Contribution (a person puts in)"}</SelectItem>
            <SelectItem key="SAVINGS">Savings (moved into an account)</SelectItem>
          </Select>
          <Input
            label="Name"
            placeholder={d.kind === "INCOME" ? (personal ? `${whose}'s pay` : "Gennaro's contribution") : d.kind === "SAVINGS" ? "Joint savings" : "Groceries & dining"}
            value={d.name}
            onValueChange={(name) => set({ name })}
          />
          {d.kind === "EXPENSE" ? (
            <>
              <SearchMultiSelect
                label="Categories"
                value={d.categories}
                onChange={(categories) => set({ categories })}
                description={
                  d.categories.length
                    ? `A category can be in only one spending line at a time in ${personal ? `${whose}'s` : "the household"} budget.`
                    : `None: everything else. This line takes all of ${personal ? `${whose}'s` : "the household's"} spending no other line covers (e.g. a personal allowance).`
                }
                options={catOptions.map((c) => ({ key: c, label: c }))}
              />
              <div className="flex gap-2 items-end">
                <Input
                  size="sm"
                  label="Add a category not in the list"
                  placeholder="Baby: Furniture"
                  description='Sub-category: "Parent: Child". A line on the parent covers its sub-categories.'
                  value={extraCat}
                  onValueChange={setExtraCat}
                />
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={!extraCat.trim()}
                  onPress={() => {
                    const c = extraCat.trim();
                    if (c && !d.categories.includes(c)) set({ categories: [...d.categories, c] });
                    setExtraCat("");
                  }}
                >
                  Add
                </Button>
              </div>
            </>
          ) : d.kind === "SAVINGS" ? (
            <>
              <Select
                label="Saved where"
                selectedKeys={new Set([d.accountId === KEEP ? KEEP : "accounts"])}
                onSelectionChange={(k) => set({ accountId: (Array.from(k as Set<string>)[0] as string) === KEEP ? KEEP : "" })}
                description={
                  d.accountId === KEEP
                    ? "Counts what's left: income − spending − account savings" + (personal ? " − what goes to the household" : "") + ". RSUs you hold count here."
                    : "Counts how much these accounts' balances grew over the period (daily balances): money kept, a vest you don't sell, a sale moved into a fund. Market moves count too."
                }
              >
                <SelectItem key="accounts" textValue="In accounts">
                  In accounts (balance growth)
                </SelectItem>
                <SelectItem key={KEEP} textValue="Keep (no account)">
                  Keep (no account): what&apos;s left
                </SelectItem>
              </Select>
              {d.accountId !== KEEP && (
                <SearchMultiSelect
                  label="Accounts"
                  placeholder="Savings, brokerage, 401(k)…"
                  value={d.accountIds}
                  onChange={(accountIds) => set({ accountIds })}
                  options={accounts
                    // Money is kept in these; loans and cards don't hold savings.
                    .filter((a) => (a.active !== false && a.type !== "LOAN" && a.type !== "CREDIT") || d.accountIds.includes(a.id))
                    .map((a) => ({ key: a.id, label: a.name }))}
                />
              )}
            </>
          ) : (
            <>
              <SearchMultiSelect
                label="Counts only (optional)"
                placeholder="All of their income"
                value={d.categories.filter(isIncomeCategory)}
                onChange={(categories) => set({ categories })}
                description={
                  personal
                    ? 'Income categories this line measures, e.g. "Income: RSU" for vests tagged so (in brokerage too). Empty: a share of their other income.'
                    : 'Only money arriving in the household tagged with these categories and naming them counts here (e.g. the transfer from an RSU sale, tagged "Income: RSUs" + them, or one item of an itemized deposit). Empty: everything else they send (transfers, bills paid directly).'
                }
                options={[...new Set([...catOptions.filter(isIncomeCategory), ...d.categories.filter(isIncomeCategory)])].map((c) => ({ key: c, label: c }))}
              />
              {personal ? null : (
                <Select label="Contributor" selectedKeys={d.personId ? new Set([d.personId]) : new Set()} onSelectionChange={(k) => set({ personId: (Array.from(k as Set<string>)[0] as string) ?? "" })}>
                  {people.map((p) => (
                    <SelectItem key={p.id} textValue={p.name}>
                      {p.name}
                    </SelectItem>
                  ))}
                </Select>
              )}
            </>
          )}
          {d.kind !== "INCOME" && (
            <Select
              label="Paid for by"
              selectedKeys={new Set([d.fundedBy || DEFAULT_FUNDING])}
              onSelectionChange={(k) => {
                const v = (Array.from(k as Set<string>)[0] as string) ?? DEFAULT_FUNDING;
                set({ fundedBy: v === DEFAULT_FUNDING ? "" : v });
              }}
              description={
                d.kind === "SAVINGS" && d.accountId === KEEP
                  ? d.fundedBy
                    ? "Keeps what's left of that income (after the household), minus the spending and savings lines it pays for."
                    : "Keeps what's left of everything no other Keep line takes."
                  : personal
                    ? "Which income line pays for this. A Keep line for that income counts what's left of it."
                    : "Which contribution line pays for this. When that line's person pays for it from their own account, it counts on that line; anyone else's goes to their default line."
              }
            >
              {[
                <SelectItem key={DEFAULT_FUNDING} textValue="Default">
                  Default
                </SelectItem>,
                ...payers.map((p) => (
                  <SelectItem key={p.key} textValue={p.label}>
                    {p.label}
                  </SelectItem>
                )),
              ]}
            </Select>
          )}
          {d.kind === "INCOME" && d.categories.some(isIncomeCategory) && (
            <Checkbox isSelected={d.fundingDefault} onValueChange={(fundingDefault) => set({ fundingDefault })}>
              <span className="text-sm">Default line for {personal ? whose : "this person"}</span>
              <span className="block text-xs text-default-500">
                {personal
                  ? "Also takes their income no other line counts, and what they sent the household that isn't tagged."
                  : "Also takes their money that isn't tagged: transfers into joint, and spending they paid for lines with no funding source (or no line)."}
              </span>
            </Checkbox>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Input label="Amount" type="number" startContent={<span className="text-default-400 text-sm">$</span>} value={d.amount} onValueChange={(amount) => set({ amount })} />
            <Select label="Per" selectedKeys={new Set([d.period])} onSelectionChange={(k) => set({ period: (Array.from(k as Set<string>)[0] as BudgetPeriod) ?? "MONTHLY" })}>
              {BUDGET_PERIODS.map((p) => (
                <SelectItem key={p}>{BUDGET_PERIOD_LABELS[p]}</SelectItem>
              ))}
            </Select>
          </div>
          {d.kind === "EXPENSE" && d.period === "ONCE" && (
            <span className="text-xs text-default-500">
              With an end date, this is one amount for those dates (baby prep until the birth): everything spent between them counts, with no monthly pacing. Without one, it belongs to the month it starts in.
            </span>
          )}
          {d.version && !(isSpanLine({ ...d, id: "", seriesId: "", effectiveFrom: d.version.from, effectiveTo: d.version.to, amount: 0 })) && (
            <div className="flex flex-col gap-1">
              <div className="flex gap-2">
                <Button size="sm" variant={d.mode === "correct" ? "solid" : "flat"} color={d.mode === "correct" ? "primary" : "default"} onPress={() => set({ mode: "correct" })}>
                  Correct this version
                </Button>
                <Button size="sm" variant={d.mode === "range" ? "solid" : "flat"} color={d.mode === "range" ? "primary" : "default"} onPress={() => set({ mode: "range" })}>
                  Change from a date
                </Button>
              </div>
              <span className="text-xs text-default-500">
                {d.mode === "correct"
                  ? `Edits the version for ${rangeText(d.version.from, d.version.to)} in place; nothing else changes.`
                  : "Sets these values for the dates below. Versions around them are trimmed or split, so other months keep their amounts."}
              </span>
            </div>
          )}
          {(!d.version || d.mode === "range") && (
            <div className="grid grid-cols-2 gap-3">
              <Input label={editing ? "From" : "Starts on"} type="date" placeholder=" " value={d.effectiveFrom} onValueChange={(effectiveFrom) => set({ effectiveFrom })} />
              <EndDateInput
                label="Until (optional)"
                value={d.effectiveTo}
                min={d.effectiveFrom}
                onChange={(effectiveTo) => set({ effectiveTo })}
                emptyDescription={editing ? "No end date: it runs until the next version starts" : "No end date: open-ended"}
              />
            </div>
          )}
          {editing && <Input label="Why it changed (optional)" placeholder="baby arrives" value={d.label} onValueChange={(label) => set({ label })} />}
          <NotesField value={d.notes} onChange={(notes) => set({ notes })} placeholder="What it's for, what's included, anything to remember" />
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>
            Cancel
          </Button>
          <Button color="primary" isLoading={saving} isDisabled={(!d.version || d.mode === "range") && endsBeforeStart(d.effectiveFrom, d.effectiveTo)} onPress={save}>
            Save
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
