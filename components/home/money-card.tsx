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

export function MoneyCard() {
  const [s, setS] = useState<Summary | null | undefined>(undefined);
  useEffect(() => {
    callOp(financeClient, "get_finance_summary", {})
      .then((r) => setS("error" in r ? null : r.result))
      .catch(() => setS(null));
  }, []);
  if (s === null) return null;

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
