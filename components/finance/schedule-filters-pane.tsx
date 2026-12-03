"use client";

// The Scheduled page's filters, in the same side pane as Transactions'
// (FilterSidePane: beside the list, pushing it aside): whose budget, type,
// autopay, accounts and categories. The rules are scheduleFilterMatches
// (lib/finance/schedule-search.ts).

import React, { useState } from "react";
import { Autocomplete, AutocompleteItem, Button } from "@heroui/react";
import { FaTimes } from "react-icons/fa";

import { FilterSidePane } from "@/components/filter-side-pane";
import { FilterSection, Label, Toggle } from "@/components/finance/transaction-filters-pane";
import { NO_SCHEDULE_FILTERS, type ScheduleFilters } from "@/lib/finance/schedule-search";

const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

export const SCHEDULE_TYPE_LABELS: Record<string, string> = { EXPENSE: "Bills", INCOME: "Money in", TRANSFER: "Transfers" };

export function ScheduleFiltersPane({
  isOpen,
  onClose,
  value: f,
  onChange,
  accounts,
  categories,
  ledgers,
  matching,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  value: ScheduleFilters;
  onChange: (patch: Partial<ScheduleFilters>) => void;
  accounts: Array<{ id: string; name: string }>;
  categories: string[];
  /** Budgets: household and each person with one. */
  ledgers: Array<{ key: string; name: string }>;
  matching: number;
  children: React.ReactNode;
}) {
  const [catText, setCatText] = useState("");
  return (
    <FilterSidePane
      isOpen={isOpen}
      onClose={onClose}
      footer={
        <>
          <span className="text-sm text-default-500 mr-auto">{matching} shown</span>
          <Button size="sm" variant="light" onPress={() => onChange(NO_SCHEDULE_FILTERS)}>
            Reset
          </Button>
        </>
      }
      pane={
        <>
          {ledgers.length > 1 && (
            <FilterSection label="Counts in">
              <Toggle on={!f.ledger} onClick={() => onChange({ ledger: "" })}>
                Any budget
              </Toggle>
              {ledgers.map((l) => (
                <Toggle key={l.key} on={f.ledger === l.key} onClick={() => onChange({ ledger: f.ledger === l.key ? "" : l.key })}>
                  {l.name}
                </Toggle>
              ))}
            </FilterSection>
          )}

          <FilterSection label="Show">
            {Object.entries(SCHEDULE_TYPE_LABELS).map(([k, label]) => (
              <Toggle key={k} on={f.types.includes(k)} onClick={() => onChange({ types: toggle(f.types, k) })}>
                {label}
              </Toggle>
            ))}
          </FilterSection>

          <FilterSection label="Paid">
            <Toggle on={!f.pays} onClick={() => onChange({ pays: "" })}>
              Either way
            </Toggle>
            <Toggle on={f.pays === "auto"} onClick={() => onChange({ pays: f.pays === "auto" ? "" : "auto" })}>
              Autopay
            </Toggle>
            <Toggle on={f.pays === "manual"} warn onClick={() => onChange({ pays: f.pays === "manual" ? "" : "manual" })}>
              By hand
            </Toggle>
          </FilterSection>

          <FilterSection label={`Accounts${f.accounts.length ? ` · ${f.accounts.length}` : ""}`}>
            {accounts.map((a) => (
              <Toggle key={a.id} on={f.accounts.includes(a.id)} onClick={() => onChange({ accounts: toggle(f.accounts, a.id) })}>
                {a.name}
              </Toggle>
            ))}
          </FilterSection>

          <div className="space-y-2">
            <Label>Categories{f.cats.length ? ` · ${f.cats.length}` : ""}</Label>
            {f.cats.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {f.cats.map((c) => (
                  <Toggle key={c} on onClick={() => onChange({ cats: f.cats.filter((x) => x !== c) })}>
                    {c} <FaTimes className="inline text-[10px] ml-1 opacity-70" />
                  </Toggle>
                ))}
              </div>
            )}
            <Autocomplete
              aria-label="Add a category"
              size="sm"
              placeholder="Add a category…"
              inputValue={catText}
              onInputChange={setCatText}
              selectedKey={null}
              onSelectionChange={(k) => {
                if (k) onChange({ cats: [...f.cats, String(k)] });
                setCatText("");
              }}
            >
              {categories
                .filter((c) => !f.cats.includes(c))
                .map((c) => (
                  <AutocompleteItem key={c}>{c}</AutocompleteItem>
                ))}
            </Autocomplete>
            <p className="text-xs text-default-400">A parent category includes its sub-categories.</p>
          </div>
        </>
      }
    >
      {children}
    </FilterSidePane>
  );
}
