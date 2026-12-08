"use client";

// Reference data most finance pages need: accounts, household members,
// spend groups, and the category vocabulary (lib/finance/category-list.ts)
// + active rules.

import { useCallback, useEffect, useState } from "react";

import { financeClient } from "@/components/finance/client";
import { type CategoryRule } from "@/lib/finance/categories";
import { loadCategoryVocabulary } from "@/lib/finance/category-list";
import { listAccounts, listHouseholdPeople, listSpendGroups, type HouseholdPerson } from "@/lib/finance/data";
import { sortSpendGroups } from "@/lib/finance/spend-groups";
import { financePeople } from "@/lib/finance/ledger";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type FinanceRefs = {
  accounts: any[];
  /** Who finance pickers and lists show (financePeople): members with a login, those opted in, and current account owners. */
  people: HouseholdPerson[];
  /** Every household member, for keeping people referenced by other saved data (paychecks) via financePeople. */
  household: HouseholdPerson[];
  groups: any[];
  rules: CategoryRule[];
  categories: string[];
  loading: boolean;
  /** What couldn't be loaded (the rest still is), after one retry; null when all loaded. */
  error: string | null;
  reload: () => Promise<void>;
};

export function useFinanceRefs(): FinanceRefs {
  const [state, setState] = useState<Omit<FinanceRefs, "reload">>({ accounts: [], people: [], household: [], groups: [], rules: [], categories: [], loading: true, error: null });

  // Each part on its own, so one failing load doesn't blank the others (a
  // page without its people would show everyone's rows as "Household"),
  // tried twice; what still fails is reported in `error`.
  const reload = useCallback(async () => {
    const once = () =>
      Promise.allSettled([listAccounts(financeClient), listHouseholdPeople(financeClient), listSpendGroups(financeClient), loadCategoryVocabulary(financeClient)] as const);
    let res = await once();
    if (res.some((r) => r.status === "rejected")) {
      await new Promise((r) => setTimeout(r, 1500));
      res = await once();
    }
    const [a, h, g, v] = res;
    const names = ["accounts", "people", "spend groups", "categories"];
    const failed = res.flatMap((r, i) => (r.status === "rejected" ? [names[i]] : []));
    for (const r of res) if (r.status === "rejected") console.error("[finance] loading reference data failed", r.reason);
    setState((prev) => {
      const accounts = a.status === "fulfilled" ? a.value : prev.accounts;
      const household = h.status === "fulfilled" ? h.value : prev.household;
      const vocab = v.status === "fulfilled" ? v.value : { rules: prev.rules, categories: prev.categories };
      return {
        accounts,
        household,
        people: financePeople(household, accounts.flatMap((x: any) => x.ownerPersonIds ?? [])),
        groups: g.status === "fulfilled" ? sortSpendGroups(g.value) : prev.groups,
        rules: vocab.rules,
        categories: vocab.categories,
        loading: false,
        error: failed.length ? `Couldn't load ${failed.join(", ")}` : null,
      };
    });
  }, []);

  useEffect(() => {
    reload().catch((e) => {
      console.error("[finance] loading reference data failed", e);
      setState((s) => ({ ...s, loading: false, error: "Couldn't load the finance reference data" }));
    });
  }, [reload]);

  return { ...state, reload };
}
