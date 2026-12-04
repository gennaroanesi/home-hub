"use client";

// /finance/investment-changes — every change in shares in the investment
// accounts, by day, found from the daily position history
// (list_finance_position_changes). Buys and sales the account's cash
// explains, 401(k) contributions and fund switches are matched on their own;
// shares that arrived or left with nothing to explain them wait for an
// answer. An RSU vest is confirmed with its shares and value (from the
// statement): that records it as income and moves its sales off income
// (review_finance_position_change; Undo = clear_finance_position_review).
// lib/finance/position-review.ts holds the rules shared with the phone.

/* eslint-disable @typescript-eslint/no-explicit-any */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Chip } from "@heroui/chip";
import { Input } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { Spinner, addToast } from "@heroui/react";

import { FinanceShell } from "@/components/finance/finance-shell";
import { financeClient } from "@/components/finance/client";
import { EmptyState, Money } from "@/components/finance/ui";
import { useUrlState } from "@/components/use-url-state";
import { callOp } from "@/lib/ops-client";
import { addDays, fmtCurrency, fmtDate, todayIso } from "@/lib/finance/dates";
import { GUESS_LABEL, KIND_LABEL, dayBulkAnswers, groupByDay, kindsFor, type ReviewKind } from "@/lib/finance/position-review";
import type { OpOutput } from "@/lib/ops/registry";

type Change = OpOutput<"list_finance_position_changes">["changes"][number];

const fmtShares = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, "").replace(/\.$/, ""));
const keyOf = (c: Change) => `${c.accountId}|${c.holdingKey}|${c.toDate}`;

/** The answers offered as buttons; the rest sit behind "Other". */
const MAIN_IN: ReviewKind[] = ["VEST", "BUY", "MOVED_IN", "IGNORE"];
const MAIN_OUT: ReviewKind[] = ["SELL", "MOVED_OUT", "IGNORE"];

export default function InvestmentChangesPage() {
  const [show, setShow] = useUrlState("show", "open");
  const [accountId, setAccountId] = useUrlState("account");
  const [changes, setChanges] = useState<Change[]>([]);
  const [range, setRange] = useState<{ first: string | null; last: string | null; days: number }>({ first: null, last: null, days: 0 });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await callOp(financeClient, "list_finance_position_changes", { from: addDays(todayIso(), -365) });
    setLoading(false);
    if ("error" in r) {
      addToast({ title: "Couldn't load the changes", description: r.error, color: "danger" });
      return;
    }
    setChanges(r.result.changes);
    setRange({ first: r.result.firstDay, last: r.result.lastDay, days: r.result.days });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const accounts = useMemo(() => [...new Map(changes.map((c) => [c.accountId, c.account])).entries()].map(([id, name]) => ({ id, name })), [changes]);
  const visible = changes.filter((c) => (!accountId || c.accountId === accountId) && (show === "all" || c.open || !!c.review));
  const days = groupByDay(visible);
  const open = changes.filter((c) => c.open && (!accountId || c.accountId === accountId)).length;

  async function answer(c: Change, kind: ReviewKind, numbers: { shares?: number; price?: number; value?: number } = {}) {
    setBusy(keyOf(c));
    const r = await callOp(financeClient, "review_finance_position_change", { accountId: c.accountId, holdingKey: c.holdingKey, date: c.toDate, kind, ...numbers });
    setBusy(null);
    if ("error" in r) {
      addToast({ title: "Couldn't save", description: r.error, color: "danger" });
      return;
    }
    if (kind === "VEST") {
      const moved = r.result.salesRetagged.length;
      addToast({ title: `RSU vest recorded: ${fmtCurrency(r.result.value)} as income`, description: moved ? `${moved} sale${moved === 1 ? "" : "s"} after it no longer count as income` : undefined, color: "success" });
    }
    await load();
  }

  async function answerAll(list: Change[], kind: ReviewKind) {
    setBusy("bulk");
    for (const c of list) {
      const r = await callOp(financeClient, "review_finance_position_change", { accountId: c.accountId, holdingKey: c.holdingKey, date: c.toDate, kind });
      if ("error" in r) {
        addToast({ title: `Couldn't save ${c.ticker ?? c.holdingKey}`, description: r.error, color: "danger" });
        break;
      }
    }
    setBusy(null);
    await load();
  }

  async function undo(c: Change) {
    setBusy(keyOf(c));
    const r = await callOp(financeClient, "clear_finance_position_review", { accountId: c.accountId, holdingKey: c.holdingKey, date: c.toDate });
    setBusy(null);
    if ("error" in r) {
      addToast({ title: "Couldn't undo", description: r.error, color: "danger" });
      return;
    }
    await load();
  }

  const subtitle = range.first ? `Position history ${fmtDate(range.first)} – ${fmtDate(range.last!)}` : undefined;

  return (
    <FinanceShell title="Investment changes" subtitle={subtitle} onSynced={load}>
      <div className="max-w-7xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1">
            <Button size="sm" variant={show !== "all" ? "solid" : "flat"} color={show !== "all" ? "primary" : "default"} onPress={() => setShow(null)}>
              To review{open ? ` · ${open}` : ""}
            </Button>
            <Button size="sm" variant={show === "all" ? "solid" : "flat"} color={show === "all" ? "primary" : "default"} onPress={() => setShow("all")}>
              All changes
            </Button>
          </div>
          {accounts.length > 1 && (
            <Select
              size="sm"
              aria-label="Account"
              className="max-w-xs"
              placeholder="All accounts"
              selectedKeys={accountId ? [accountId] : []}
              onSelectionChange={(keys) => setAccountId((Array.from(keys)[0] as string) || null)}
            >
              {accounts.map((a) => (
                <SelectItem key={a.id}>{a.name}</SelectItem>
              ))}
            </Select>
          )}
          <p className="text-xs text-default-500 basis-full">
            Shares that arrived or left with no cash to explain them wait here: say what they were. An RSU vest is recorded as income at the value you confirm (the statement&apos;s), and the sales after it
            stop counting as income, so the vest counts once. Buys, sales, 401(k) contributions and fund switches are matched on their own{show !== "all" ? " (see All changes)" : ""}.
          </p>
        </div>

        {loading ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : days.length === 0 ? (
          <Card>
            <CardBody>
              <EmptyState title={show === "all" ? "No changes in shares" : "Nothing to review"}>
                {range.days ? (show === "all" ? "No positions changed in the last year." : "Every change in shares is explained or answered.") : "No position history yet: it builds from each sync."}
              </EmptyState>
            </CardBody>
          </Card>
        ) : (
          days.map((d) => (
            <Card key={d.date}>
              <CardHeader className="flex items-center justify-between pb-1">
                <span className="font-semibold">{fmtDate(d.date)}</span>
                <div className="flex items-center gap-2">
                  {dayBulkAnswers(d.changes).map((b) => (
                    <Button key={b.kind} size="sm" variant="flat" isDisabled={!!busy} isLoading={busy === "bulk"} onPress={() => void answerAll(b.changes, b.kind)}>
                      {b.label}
                    </Button>
                  ))}
                  {d.open > 0 && (
                    <Chip size="sm" color="warning" variant="flat">
                      {d.open} to review
                    </Chip>
                  )}
                </div>
              </CardHeader>
              <CardBody className="pt-1 divide-y divide-default-100">
                {d.changes.map((c) => (
                  <ChangeRow key={keyOf(c)} c={c} busy={busy === keyOf(c)} onAnswer={answer} onUndo={undo} />
                ))}
              </CardBody>
            </Card>
          ))
        )}
      </div>
    </FinanceShell>
  );
}

function ChangeRow({
  c,
  busy,
  onAnswer,
  onUndo,
}: {
  c: Change;
  busy: boolean;
  onAnswer: (c: Change, kind: ReviewKind, numbers?: { shares?: number; price?: number; value?: number }) => Promise<void>;
  onUndo: (c: Change) => Promise<void>;
}) {
  const [vesting, setVesting] = useState(false);
  const [changing, setChanging] = useState(false);
  const rising = c.delta > 0;
  const answered = c.review;
  const showActions = c.open || changing;
  const main = rising ? MAIN_IN : MAIN_OUT;
  const others = kindsFor(c.delta).filter((k) => !main.includes(k));

  return (
    <div className="py-3 space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-semibold">{c.ticker ?? c.holdingKey.replace(/^FUND:/, "")}</span>
        <span className={rising ? "text-success-600" : "text-danger-600"}>
          {rising ? "+" : "−"}
          {fmtShares(Math.abs(c.delta))} shares
        </span>
        <span className="text-xs text-default-500">
          {fmtShares(c.before)} → {fmtShares(c.after)}
          {c.price != null && <> · {fmtCurrency(c.price)} a share that day</>}
        </span>
        {c.value != null && (
          <span className="text-sm">
            ≈ <Money value={c.value} cents={false} />
          </span>
        )}
        <span className="text-xs text-default-400 ml-auto">{c.account}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {answered ? (
          <Chip size="sm" color="success" variant="flat">
            {KIND_LABEL[answered.kind]}
            {answered.kind === "VEST" && answered.value != null && <> · {fmtCurrency(answered.value)}</>}
          </Chip>
        ) : (
          <Chip size="sm" variant="flat" color={c.open ? "warning" : "default"}>
            {GUESS_LABEL[c.guess]}
            {c.guess === "EXCHANGE" && c.exchangedWith && <> with {c.exchangedWith.replace(/^FUND:/, "")}</>}
          </Chip>
        )}
        {answered?.kind === "VEST" && answered.salesRetagged > 0 && (
          <span className="text-default-500">
            {answered.salesRetagged} sale{answered.salesRetagged === 1 ? "" : "s"} after it moved off income
          </span>
        )}
        {c.cash.map((r) => (
          <span key={r.id} className="text-default-500">
            {fmtDate(r.date)} <Money value={r.amount} /> {r.description}
          </span>
        ))}
        {c.open && c.noCashRows.length > 0 && (
          <span className="text-default-500">
            The bank shows {c.noCashRows.length} $0 row{c.noCashRows.length === 1 ? "" : "s"} for it ({fmtDate(c.noCashRows[0].date)}): shares deposited
          </span>
        )}
        {!c.cashHistory && !answered && <span className="text-default-400">Before this account&apos;s cash history starts, so nothing could explain it</span>}
        {answered && (
          <Button size="sm" variant="light" isDisabled={busy} onPress={() => void onUndo(c)}>
            Undo
          </Button>
        )}
        {!c.open && !answered && !changing && (
          <Button size="sm" variant="light" onPress={() => setChanging(true)}>
            Change
          </Button>
        )}
      </div>

      {showActions && !answered && !vesting && (
        <div className="flex flex-wrap gap-2">
          {main.map((k) => (
            <Button key={k} size="sm" variant={k === "VEST" ? "solid" : "flat"} color={k === "VEST" ? "primary" : "default"} isDisabled={busy} onPress={() => (k === "VEST" ? setVesting(true) : void onAnswer(c, k))}>
              {KIND_LABEL[k]}
            </Button>
          ))}
          {others.length > 0 && (
            <Select size="sm" aria-label="Other answer" placeholder="Other…" className="w-40" selectedKeys={[]} onSelectionChange={(keys) => void onAnswer(c, Array.from(keys)[0] as ReviewKind)}>
              {others.map((k) => (
                <SelectItem key={k}>{KIND_LABEL[k]}</SelectItem>
              ))}
            </Select>
          )}
        </div>
      )}

      {vesting && !answered && <VestForm c={c} busy={busy} onCancel={() => setVesting(false)} onConfirm={(n) => onAnswer(c, "VEST", n).then(() => setVesting(false))} />}
    </div>
  );
}

/** Shares, price and value of a vest: any one edited fills the others; the value is what counts as income. */
function VestForm({ c, busy, onCancel, onConfirm }: { c: Change; busy: boolean; onCancel: () => void; onConfirm: (n: { shares: number; price: number; value: number }) => Promise<void> }) {
  const [shares, setShares] = useState(String(Math.abs(c.delta)));
  const [price, setPrice] = useState(c.price != null ? c.price.toFixed(2) : "");
  const [value, setValue] = useState(c.value != null ? c.value.toFixed(2) : "");
  const n = { shares: parseFloat(shares), price: parseFloat(price), value: parseFloat(value) };
  const ok = n.shares > 0 && n.price > 0 && n.value > 0;
  const sales = c.cash.length;

  const fromPrice = (p: string) => {
    setPrice(p);
    const v = parseFloat(p) * n.shares;
    if (Number.isFinite(v)) setValue(v.toFixed(2));
  };
  const fromValue = (v: string) => {
    setValue(v);
    const p = parseFloat(v) / n.shares;
    if (Number.isFinite(p)) setPrice(p.toFixed(4));
  };
  const fromShares = (s: string) => {
    setShares(s);
    const v = parseFloat(s) * n.price;
    if (Number.isFinite(v)) setValue(v.toFixed(2));
  };

  return (
    <div className="rounded-lg border border-default-200 p-3 space-y-3 max-w-2xl">
      <p className="text-sm font-medium">RSU vest on {fmtDate(c.toDate)}</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <Input size="sm" label="Shares received" type="number" value={shares} onValueChange={fromShares} />
        <Input size="sm" label="Price per share (vest FMV)" type="number" value={price} onValueChange={fromPrice} startContent="$" />
        <Input size="sm" label="Value" type="number" value={value} onValueChange={fromValue} startContent="$" />
      </div>
      <p className="text-xs text-default-500">
        The statement has the vest&apos;s value; the price shown is that day&apos;s close. {ok && <>Adds {fmtCurrency(n.value)} as RSU income in {c.account}</>}
        {ok && sales === 0 && <>; the sales after it stop counting as income.</>}
      </p>
      <div className="flex gap-2">
        <Button size="sm" color="primary" isDisabled={!ok || busy} isLoading={busy} onPress={() => void onConfirm(n)}>
          Confirm vest
        </Button>
        <Button size="sm" variant="light" onPress={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
