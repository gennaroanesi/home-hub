"use client";

// The overview's cash-flow card: today's cash, then each scheduled payment
// in the next 30 days with the balance after it; rows that dip below the
// buffer are flagged (lib/finance/cash-forecast.ts).

import React from "react";
import NextLink from "next/link";
import { Card, CardBody, CardHeader } from "@heroui/card";

import { Money } from "@/components/finance/ui";
import { fmtDate } from "@/lib/finance/dates";
import type { CashForecast } from "@/lib/finance/cash-forecast";
import { CASH_FLOW_SCOPES, CASH_FLOW_SCOPE_LABELS, type CashFlowScope } from "@/lib/finance/ledger";

export function CashForecastCard({
  forecast,
  accountCount,
  scope,
  onScope,
}: {
  forecast: CashForecast;
  accountCount: number;
  /** Which accounts it counts: checking (default) or checking + savings. */
  scope: CashFlowScope;
  onScope: (s: CashFlowScope) => void;
}) {
  const what = scope === "savings" ? "Checking + savings" : "Checking";
  const f = forecast;
  const dips = f.rows.filter((r) => r.low);
  const first = dips[0];
  return (
    <Card shadow="sm">
      <CardHeader className="flex justify-between gap-2 flex-wrap">
        <span className="font-semibold">Cash flow · next 30 days</span>
        <div className="flex items-center gap-3">
          <div className="inline-flex rounded-md border border-default-200 overflow-hidden text-xs" role="group" aria-label="Accounts counted">
            {CASH_FLOW_SCOPES.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onScope(s)}
                className={`px-2 py-1 ${scope === s ? "bg-primary text-primary-foreground" : "text-default-600 hover:bg-default-100"}`}
                aria-pressed={scope === s}
              >
                {CASH_FLOW_SCOPE_LABELS[s]}
              </button>
            ))}
          </div>
          <NextLink href={scope === "savings" ? "/finance/cash-flow?view=savings" : "/finance/cash-flow"} className="text-xs text-primary">
            Plan →
          </NextLink>
        </div>
      </CardHeader>
      <CardBody className="gap-3 pt-0">
        <div className="grid grid-cols-3 gap-2 text-sm">
          <div>
            <div className="text-xs text-default-500">{what} today</div>
            <Money value={f.start} className="font-semibold" />
          </div>
          <div>
            <div className="text-xs text-default-500">Lowest</div>
            {f.lowest ? (
              <span className={f.rows.some((r) => r.totalLow) ? "text-danger font-semibold" : "font-semibold"}>
                <Money value={f.lowest.balance} /> <span className="text-xs font-normal text-default-500">{fmtDate(f.lowest.date)}</span>
              </span>
            ) : (
              <span className="text-default-400">—</span>
            )}
          </div>
          <div>
            <div className="text-xs text-default-500">In 30 days</div>
            <Money value={f.end} className="font-semibold" />
          </div>
        </div>
        {first && (
          <div className="text-xs rounded-md bg-danger-50 text-danger-700 px-2 py-1.5">
            {first.lowAccount ? (
              <>
                {first.lowAccount.name} drops to <Money value={first.lowAccount.balance} /> on {fmtDate(first.date)} ({first.description}), below its <Money value={first.lowAccount.min} /> minimum.
              </>
            ) : (
              <>
                {what} drops to <Money value={first.balance} /> on {fmtDate(first.date)} ({first.description}), below {f.buffer > 0 ? <>the <Money value={f.buffer} /> buffer</> : "zero"}.
              </>
            )}
            {dips.length > 1 && ` ${dips.length - 1} more dip${dips.length > 2 ? "s" : ""} below.`}
          </div>
        )}
        {f.rows.length === 0 ? (
          <div className="text-sm text-default-500">Nothing scheduled in the next 30 days.</div>
        ) : (
          <ul className="text-sm flex flex-col divide-y divide-default-100">
            <li className="flex items-center justify-between py-1.5 gap-2 text-default-500">
              <span className="w-14 shrink-0">Today</span>
              <span className="flex-1">{what}{accountCount > 1 ? ` (${accountCount} accounts)` : ""}</span>
              <span className="w-24 text-right" />
              <Money value={f.start} className="w-24 text-right" />
            </li>
            {f.rows.map((r, i) => (
              <li key={`${r.recurringId}-${r.date}-${i}`} className={`flex items-center justify-between py-1.5 gap-2 ${r.low ? "bg-danger-50 -mx-2 px-2 rounded" : ""}`}>
                <span className={`w-14 shrink-0 ${r.overdue ? "text-warning-600" : "text-default-500"}`} title={r.overdue ? "Past due, not seen yet" : undefined}>
                  {r.overdue ? "Due" : fmtDate(r.date)}
                </span>
                <span className="flex-1 min-w-0 truncate" title={r.lowAccount ? `${r.lowAccount.name} after: ${r.lowAccount.balance.toFixed(2)} (minimum ${r.lowAccount.min})` : undefined}>
                  {r.description}
                  {accountCount > 1 && (
                    <span className="text-default-400">
                      {" "}
                      · {r.account}
                      {r.toAccount ? ` → ${r.toAccount}` : ""}
                    </span>
                  )}
                  {r.lowAccount && (
                    <span className="block text-xs text-danger">
                      {r.lowAccount.name} → <Money value={r.lowAccount.balance} /> (min <Money value={r.lowAccount.min} cents={false} />)
                    </span>
                  )}
                </span>
                <span className="w-24 text-right">{r.toAccount ? <span className="text-default-400"><Money value={Math.abs(r.scheduled)} /></span> : <Money value={r.amount} sign />}</span>
                <span className={`w-24 text-right font-medium ${r.totalLow ? "text-danger" : ""}`} title={accountCount > 1 ? `${r.account} after: ${r.accountBalance.toFixed(2)}` : undefined}>
                  <Money value={r.balance} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
