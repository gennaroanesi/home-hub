"use client";

// The home page's money card: the finance overview at a glance (checking
// today and its lowest point in the next 30 days, this month's spending vs
// the budget, the next few payments). Same read as the phone's finance
// home, get_finance_summary. The eye button hides every amount on this
// device (components/finance/hide-amounts.tsx). Hidden when the read fails.

import React, { useEffect, useState } from "react";
import NextLink from "next/link";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Spinner } from "@heroui/react";
import { FaWallet } from "react-icons/fa";

import { financeClient } from "@/components/finance/client";
import { BudgetBar, Money } from "@/components/finance/ui";
import { HideAmountsButton } from "@/components/finance/hide-amounts";
import { callOp } from "@/lib/ops-client";
import { fmtDate } from "@/lib/finance/dates";
import type { OpOutput } from "@/lib/ops/registry";

type Summary = OpOutput<"get_finance_summary">;

// Whose money the card shows, remembered on this device.
const SCOPES = [
  { key: "me", label: "Mine" },
  { key: "household", label: "Household" },
  { key: "all", label: "Everyone" },
] as const;
type Scope = (typeof SCOPES)[number]["key"];
const SCOPE_KEY = "hh:money-card-scope";

function readScope(): Scope {
  try {
    const v = window.localStorage.getItem(SCOPE_KEY);
    return SCOPES.some((s) => s.key === v) ? (v as Scope) : "household";
  } catch {
    return "household";
  }
}

export function MoneyCard() {
  const [scope, setScopeState] = useState<Scope>("household");
  useEffect(() => setScopeState(readScope()), []);
  const setScope = (v: Scope) => {
    setScopeState(v);
    try {
      window.localStorage.setItem(SCOPE_KEY, v);
    } catch {
      // Not remembered; fine.
    }
  };
  const [s, setS] = useState<Summary | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setS(undefined);
    // Mine = my own accounts and budget; Household = the joint ones; Everyone = all of it.
    callOp(financeClient, "get_finance_summary", { ledger: scope, cashFlowOwnOnly: true })
      .then((r) => {
        if (!live) return;
        if ("error" in r) {
          // "Mine" needs a household login; anything else failing hides the card.
          if (scope === "me") setScope("household");
          else setFailed(true);
        } else setS(r.result);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps
  if (failed) return null;

  const f = s?.forecast;
  const dip = f?.rows.find((r) => r.low);
  const b = s?.budget;
  return (
    <Card shadow="sm" radius="md">
      <CardHeader className="flex items-center gap-2 pb-1">
        <span className="text-default-500">
          <FaWallet />
        </span>
        <h2 className="font-semibold text-foreground">Money</h2>
        <span className="ml-auto flex items-center gap-1">
          <HideAmountsButton />
          <NextLink href="/finance" className="text-xs text-primary hover:underline">
            Finance
          </NextLink>
        </span>
      </CardHeader>
      <CardBody className="pt-1 gap-3">
        <div className="inline-flex self-start rounded-md border border-default-200 overflow-hidden text-xs" role="group" aria-label="Whose money">
          {SCOPES.map((o) => (
            <button
              key={o.key}
              type="button"
              onClick={() => setScope(o.key)}
              aria-pressed={scope === o.key}
              className={`px-2.5 py-1 ${scope === o.key ? "bg-primary text-primary-foreground" : "text-default-600 hover:bg-default-100"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
        {s === undefined ? (
          <div className="flex justify-center py-4">
            <Spinner size="sm" />
          </div>
        ) : (
          <>
            {f && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="text-xs text-default-500">Checking today</div>
                  <Money value={f.start} cents={false} className="text-lg font-semibold" />
                </div>
                <div>
                  <div className="text-xs text-default-500">Lowest, next 30 days</div>
                  <Money value={f.lowest?.balance ?? f.start} cents={false} className={`text-lg font-semibold ${f.rows.some((r) => r.totalLow) ? "text-danger" : ""}`} />
                  {f.lowest && <span className="text-xs text-default-400 ml-1">{fmtDate(f.lowest.date)}</span>}
                </div>
              </div>
            )}
            {dip && (
              <NextLink href="/finance/cash-flow" className="text-xs rounded-md bg-danger-50 text-danger-700 px-2 py-1.5">
                {dip.lowAccount ? (
                  <>
                    {dip.lowAccount.name} drops to <Money value={dip.lowAccount.balance} cents={false} /> on {fmtDate(dip.date)} ({dip.description}).
                  </>
                ) : (
                  <>
                    Checking drops to <Money value={dip.balance} cents={false} /> on {fmtDate(dip.date)} ({dip.description}).
                  </>
                )}
              </NextLink>
            )}
            {b && b.allocated > 0 && (
              <NextLink href="/finance/budget" className="flex flex-col gap-1">
                <div className="flex justify-between text-sm">
                  <span className="text-default-600">Spending · {s.month}</span>
                  <span>
                    <Money value={b.spentBudgeted} cents={false} /> <span className="text-default-400">of</span> <Money value={b.allocated} cents={false} />
                  </span>
                </div>
                <BudgetBar spent={b.spentBudgeted} budgeted={b.allocated} />
              </NextLink>
            )}
            {f && f.rows.length > 0 && (
              <div>
                <div className="text-xs text-default-500 mb-1">Coming up</div>
                <ul className="text-sm flex flex-col">
                  {f.rows.slice(0, 4).map((r, i) => (
                    <li key={`${r.recurringId}-${r.date}-${i}`} className="flex items-center gap-2 py-0.5">
                      <span className={`w-12 shrink-0 ${r.overdue ? "text-warning-600" : "text-default-500"}`}>{r.overdue ? "Due" : fmtDate(r.date)}</span>
                      <span className="flex-1 min-w-0 truncate">{r.description}</span>
                      {r.toAccount ? <Money value={Math.abs(r.scheduled)} cents={false} className="text-default-400" /> : <Money value={r.amount} sign cents={false} />}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {s.uncategorizedCount > 0 && (
              <NextLink href="/finance/transactions?uncategorized=1" className="text-xs text-warning-600 hover:underline">
                {s.uncategorizedCount} transaction{s.uncategorizedCount === 1 ? "" : "s"} need a category
              </NextLink>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
