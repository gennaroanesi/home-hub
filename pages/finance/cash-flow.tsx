/**
 * /finance/cash-flow — what the balance does from today on: the accounts a
 * view counts (checking by default; + savings; everything owned, with
 * investments; or picked), every scheduled payment through the horizon
 * (30 days to a year), and what-ifs: payments you're weighing (a card
 * payment, an RSU vest, a bigger savings transfer) run through the same
 * forecast live and saved as real schedules when you decide. "Safe to pay"
 * is the most that can leave an account on a date without a later dip.
 * Engine: lib/finance/cash-forecast.ts; views and drafts:
 * lib/finance/cash-flow-drafts.ts. What-ifs stay in this browser
 * (localStorage) until saved; the view and horizon live in the URL.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import NextLink from "next/link";
import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { Input } from "@heroui/input";
import { Chip } from "@heroui/chip";
import { Select, SelectItem } from "@heroui/select";
import { Spinner, addToast } from "@heroui/react";
import { FaPlus, FaTrash, FaSave, FaPen } from "react-icons/fa";
import { Line, LineChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { FinanceShell } from "@/components/finance/finance-shell";
import { financeClient } from "@/components/finance/client";
import { Money } from "@/components/finance/ui";
import { useFinanceRefs } from "@/components/finance/use-finance-refs";
import { DateInput } from "@/components/date-input";
import { SearchMultiSelect, SearchSelect } from "@/components/search-select";
import { useUrlList, useUrlState } from "@/components/use-url-state";
import { callOp } from "@/lib/ops-client";
import { listSchedules } from "@/lib/finance/data";
import { accountTypeLabel } from "@/lib/finance/accounts";
import { cashForecast, safeToPay, type ForecastRow } from "@/lib/finance/cash-forecast";
import { CADENCES, CADENCE_LABELS, addDays, fmtCurrency, fmtDate, todayIso, type Cadence } from "@/lib/finance/dates";
import { useHideAmounts } from "@/components/finance/hide-amounts";
import {
  CASH_FLOW_VIEWS,
  CASH_FLOW_VIEW_LABELS,
  DRAFT_KIND_LABELS,
  accountsForView,
  draftProblem,
  draftToSchedule,
  draftToScheduleInput,
  type CashFlowDraft,
  type CashFlowView,
  type DraftKind,
} from "@/lib/finance/cash-flow-drafts";

const HORIZONS = [30, 90, 180, 365] as const;
const HORIZON_LABELS: Record<number, string> = {
  30: "30 days",
  90: "3 months",
  180: "6 months",
  365: "1 year",
};
const DRAFTS_KEY = "hh:cash-flow:what-ifs";
const LINE = "#006fee";
const BUFFER = "#f5a524";

function loadDrafts(): CashFlowDraft[] {
  try {
    const raw = window.localStorage.getItem(DRAFTS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function storeDrafts(list: CashFlowDraft[]) {
  try {
    window.localStorage.setItem(DRAFTS_KEY, JSON.stringify(list));
  } catch {
    // Private mode / blocked storage: the what-ifs just don't survive a reload.
  }
}

const newDraft = (accountId: string, date: string): CashFlowDraft => ({
  id: `whatif-${Date.now().toString(36)}`,
  description: "",
  kind: "out",
  amount: 0,
  accountId,
  toAccountId: null,
  date,
  cadence: "ONCE",
  endDate: null,
});

export default function CashFlowPage() {
  const refs = useFinanceRefs();
  const today = todayIso();
  const [schedules, setSchedules] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // The view and horizon live in the URL (refresh / share): ?view=everything&days=365&accounts=a,b
  const [viewParam, setView] = useUrlState("view", "checking");
  const view: CashFlowView = (CASH_FLOW_VIEWS as readonly string[]).includes(viewParam) ? (viewParam as CashFlowView) : "checking";
  const [customIds, setCustomIds] = useUrlList("accounts");
  const [daysParam, setDays] = useUrlState("days", "90");
  const days = (HORIZONS as readonly number[]).includes(Number(daysParam)) ? Number(daysParam) : 90;

  const [drafts, setDraftsState] = useState<CashFlowDraft[]>([]);
  useEffect(() => setDraftsState(loadDrafts()), []);
  const setDrafts = (next: CashFlowDraft[]) => {
    setDraftsState(next);
    storeDrafts(next);
  };
  const [editing, setEditing] = useState<CashFlowDraft | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSchedules(await listSchedules(financeClient));
    } catch (err) {
      console.error(err);
      addToast({ title: "Couldn't load schedules", color: "danger" });
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const activeAccounts = useMemo(() => refs.accounts.filter((a) => a.active !== false), [refs.accounts]);
  const accounts = useMemo(() => accountsForView(refs.accounts, view, customIds), [refs.accounts, view, customIds]);
  const accountName = useMemo(() => new Map(refs.accounts.map((a) => [a.id, a.name ?? ""])), [refs.accounts]);

  // Drafts being edited count too, so the numbers move while typing.
  const liveDrafts = useMemo(() => {
    const list = editing && !draftProblem(editing) ? [...drafts.filter((d) => d.id !== editing.id), editing] : drafts;
    return list.filter((d) => !draftProblem(d));
  }, [drafts, editing]);
  const forecast = useMemo(() => cashForecast(accounts, [...schedules, ...liveDrafts.map(draftToSchedule)], today, days), [accounts, schedules, liveDrafts, today, days]);
  const dips = forecast.rows.filter((r) => r.low);

  // Safe to pay: from which account, on which day.
  const [safeAccount, setSafeAccount] = useState("");
  const [safeDate, setSafeDate] = useState(today);
  const safeFrom = accounts.some((a) => a.id === safeAccount) ? safeAccount : (accounts.find((a) => a.type === "CHECKING")?.id ?? accounts[0]?.id ?? "");
  const safe = safeFrom ? safeToPay(forecast, accounts, safeFrom, safeDate < today ? today : safeDate) : null;
  const firstCard = activeAccounts.find((a) => a.type === "CREDIT");

  function startDraft(d?: Partial<CashFlowDraft>) {
    setEditing({
      ...newDraft(accounts.find((a) => a.type === "CHECKING")?.id ?? accounts[0]?.id ?? activeAccounts[0]?.id ?? "", addDays(today, 1)),
      ...d,
    });
  }
  function keepDraft() {
    if (!editing) return;
    const problem = draftProblem(editing);
    if (problem) return addToast({ title: problem, color: "warning" });
    setDrafts(drafts.some((d) => d.id === editing.id) ? drafts.map((d) => (d.id === editing.id ? editing : d)) : [...drafts, editing]);
    setEditing(null);
  }
  async function saveAsScheduled(d: CashFlowDraft) {
    const problem = draftProblem(d);
    if (problem) return addToast({ title: problem, color: "warning" });
    setSavingId(d.id);
    const r = await callOp(financeClient, "save_finance_schedule", draftToScheduleInput(d));
    setSavingId(null);
    if ("error" in r)
      return addToast({
        title: "Couldn't save",
        description: r.error,
        color: "danger",
      });
    addToast({
      title: `Scheduled: ${d.description}`,
      description: "It's on the Scheduled page now; the sync links the real payment.",
      color: "success",
    });
    setDrafts(drafts.filter((x) => x.id !== d.id));
    if (editing?.id === d.id) setEditing(null);
    await load();
  }

  // One point per day (the balance after the day's last row), from today to the horizon.
  const chartData = useMemo(() => {
    const byDay = new Map<string, { date: string; balance: number; rows: ForecastRow[] }>();
    byDay.set(today, { date: today, balance: forecast.start, rows: [] });
    for (const r of forecast.rows) {
      const p = byDay.get(r.date) ?? {
        date: r.date,
        balance: r.balance,
        rows: [],
      };
      p.balance = r.balance;
      p.rows.push(r);
      byDay.set(r.date, p);
    }
    const pts = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
    if (pts[pts.length - 1].date < forecast.toIso) pts.push({ date: forecast.toIso, balance: forecast.end, rows: [] });
    return pts;
  }, [forecast, today]);

  const months = useMemo(() => {
    const out: Array<{
      key: string;
      label: string;
      rows: ForecastRow[];
      end: number;
    }> = [];
    for (const r of forecast.rows) {
      const key = r.date.slice(0, 7);
      let m = out[out.length - 1];
      if (!m || m.key !== key) {
        m = {
          key,
          label: fmtDate(`${key}-01`, { month: "long", year: "numeric" }),
          rows: [],
          end: r.balance,
        };
        out.push(m);
      }
      m.rows.push(r);
      m.end = r.balance;
    }
    return out;
  }, [forecast]);

  const multi = accounts.length > 1;
  const hideAmounts = useHideAmounts();
  // A long horizon reads month by month: past the first two, months start folded.
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const isOpen = (key: string, i: number) => (days <= 90 || i < 2) !== toggled.has(key);
  const toggleMonth = (key: string) =>
    setToggled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <FinanceShell title="Cash flow" subtitle="Today's balance, every scheduled payment, and what-ifs you're weighing.">
      {/* Which accounts, how far */}
      <div className="flex flex-wrap items-center gap-3 mb-3">
        <Segmented
          options={CASH_FLOW_VIEWS.map((v) => ({
            key: v,
            label: CASH_FLOW_VIEW_LABELS[v],
          }))}
          value={view}
          onChange={(v) => setView(v)}
          label="Accounts"
        />
        <Segmented
          options={HORIZONS.map((d) => ({
            key: String(d),
            label: HORIZON_LABELS[d],
          }))}
          value={String(days)}
          onChange={(v) => setDays(v)}
          label="How far"
        />
      </div>
      {view === "custom" && (
        <div className="mb-3 max-w-xl">
          <SearchMultiSelect
            label="Accounts"
            size="sm"
            value={customIds}
            onChange={(ids) => setCustomIds(ids)}
            options={activeAccounts.map((a) => ({
              key: a.id,
              label: a.name ?? "",
              detail: accountTypeLabel(a),
            }))}
          />
        </div>
      )}

      {loading || refs.loading ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : accounts.length === 0 ? (
        <Card shadow="sm">
          <CardBody className="text-sm text-default-500">
            No accounts in this view
            {view === "custom" ? ": pick some above." : "."}
          </CardBody>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
          <div className="lg:col-span-2 flex flex-col gap-4">
            {/* Headline numbers */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Stat label="Today" value={forecast.start} hint={`${accounts.length} account${accounts.length === 1 ? "" : "s"}`} />
              <Stat
                label="Lowest"
                value={forecast.lowest?.balance ?? forecast.start}
                hint={forecast.lowest ? fmtDate(forecast.lowest.date) : "no payments"}
                warn={forecast.rows.some((r) => r.totalLow)}
              />
              <Stat
                label={`In ${HORIZON_LABELS[days]}`}
                value={forecast.end}
                hint={fmtDate(forecast.toIso, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              />
              <Stat label="Buffer" value={forecast.buffer} hint={forecast.buffer ? "sum of minimums" : "no minimums set"} />
            </div>
            {dips.length > 0 && (
              <div className="text-sm rounded-md bg-danger-50 text-danger-700 px-3 py-2">
                {dips[0].lowAccount ? (
                  <>
                    {dips[0].lowAccount.name} drops to <Money value={dips[0].lowAccount.balance} /> on {fmtDate(dips[0].date)} ({dips[0].description}), below its{" "}
                    <Money value={dips[0].lowAccount.min} cents={false} /> minimum.
                  </>
                ) : (
                  <>
                    The total drops to <Money value={dips[0].balance} /> on {fmtDate(dips[0].date)} ({dips[0].description}), below{" "}
                    {forecast.buffer > 0 ? (
                      <>
                        the <Money value={forecast.buffer} cents={false} /> buffer
                      </>
                    ) : (
                      "zero"
                    )}
                    .
                  </>
                )}
                {dips.length > 1 && ` ${dips.length - 1} more dip${dips.length > 2 ? "s" : ""} below.`}
              </div>
            )}

            {/* Balance over time */}
            <Card shadow="sm">
              <CardHeader className="pb-0">
                <span className="font-semibold">
                  Balance
                  {multi ? " (all accounts in this view)" : `: ${accounts[0].name}`}
                </span>
              </CardHeader>
              <CardBody>
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                      <XAxis dataKey="date" tickFormatter={(d) => fmtDate(d, days > 90 ? { month: "short" } : undefined)} tick={{ fontSize: 10 }} minTickGap={28} stroke="#a1a1aa" />
                      <YAxis tickFormatter={(v) => (hideAmounts ? "•••" : fmtCurrency(v, { cents: false }))} tick={{ fontSize: 10 }} width={80} domain={["auto", "auto"]} stroke="#a1a1aa" />
                      <Tooltip content={<ChartTip />} />
                      {forecast.buffer > 0 && (
                        <ReferenceLine
                          y={forecast.buffer}
                          stroke={BUFFER}
                          strokeDasharray="4 4"
                          label={{
                            value: "Buffer",
                            position: "insideTopLeft",
                            fontSize: 10,
                            fill: "#a1a1aa",
                          }}
                        />
                      )}
                      <Line type="stepAfter" dataKey="balance" stroke={LINE} strokeWidth={2} dot={false} isAnimationActive={false} />
                      {chartData
                        .filter((p) => p.rows.some((r) => r.whatIf))
                        .map((p) => (
                          <ReferenceDot key={p.date} x={p.date} y={p.balance} r={5} fill="#ffffff" stroke={LINE} strokeWidth={2} />
                        ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                {forecast.rows.some((r) => r.whatIf) && <p className="text-xs text-default-400 mt-1">Open circles are what-ifs.</p>}
              </CardBody>
            </Card>

            {/* Every payment, by month */}
            <Card shadow="sm">
              <CardHeader className="flex justify-between">
                <span className="font-semibold">Payments</span>
                <NextLink href="/finance/scheduled" className="text-xs text-primary">
                  Scheduled →
                </NextLink>
              </CardHeader>
              <CardBody className="pt-0">
                {months.length === 0 ? (
                  <div className="text-sm text-default-500">Nothing scheduled in these accounts through {fmtDate(forecast.toIso)}.</div>
                ) : (
                  months.map((m, mi) => (
                    <div key={m.key} className="mb-3">
                      <button
                        type="button"
                        onClick={() => toggleMonth(m.key)}
                        aria-expanded={isOpen(m.key, mi)}
                        className="w-full flex justify-between items-baseline border-b border-default-200 pb-1 mb-1 text-left"
                      >
                        <span className="text-xs uppercase tracking-wide text-default-500">
                          {isOpen(m.key, mi) ? "▾" : "▸"} {m.label}
                          {!isOpen(m.key, mi) && (
                            <span className="normal-case tracking-normal text-default-400">
                              {" "}
                              · {m.rows.length} payment
                              {m.rows.length === 1 ? "" : "s"}
                              {m.rows.some((r) => r.whatIf) ? " incl. what-ifs" : ""}
                              {m.rows.some((r) => r.low) ? " · dips" : ""}
                            </span>
                          )}
                        </span>
                        <span className={`text-xs ${m.rows.some((r) => r.low) ? "text-danger" : "text-default-500"}`}>
                          ends at <Money value={m.end} cents={false} />
                        </span>
                      </button>
                      {isOpen(m.key, mi) && (
                        <ul className="text-sm flex flex-col">
                          {m.rows.map((r, i) => (
                            <li key={`${r.recurringId}-${r.date}-${i}`} className={`flex items-center gap-2 py-1 px-1 rounded ${r.low ? "bg-danger-50" : r.whatIf ? "bg-primary-50" : ""}`}>
                              <span className={`w-14 shrink-0 ${r.overdue ? "text-warning-600" : "text-default-500"}`}>{r.overdue ? "Due" : fmtDate(r.date)}</span>
                              <span className="flex-1 min-w-0 truncate">
                                {r.description}
                                {r.whatIf && (
                                  <Chip size="sm" variant="flat" color="primary" className="ml-1 h-5">
                                    what-if
                                  </Chip>
                                )}
                                {multi && (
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
                              <span className="w-24 text-right">
                                {r.toAccount ? (
                                  <span className="text-default-400">
                                    <Money value={Math.abs(r.scheduled)} />
                                  </span>
                                ) : (
                                  <Money value={r.amount} sign />
                                )}
                              </span>
                              <span className={`w-24 text-right font-medium ${r.totalLow ? "text-danger" : ""}`}>
                                <Money value={r.balance} />
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))
                )}
              </CardBody>
            </Card>
          </div>

          <div className="flex flex-col gap-4">
            {/* Safe to pay */}
            <Card shadow="sm">
              <CardHeader className="pb-0 flex flex-col items-start">
                <span className="font-semibold">Safe to pay</span>
                <span className="text-xs text-default-500">The most that can leave an account that day without any later point dipping below its minimum (or the buffer).</span>
              </CardHeader>
              <CardBody className="gap-2">
                <Select size="sm" label="From" selectedKeys={safeFrom ? [safeFrom] : []} onChange={(e) => e.target.value && setSafeAccount(e.target.value)}>
                  {accounts.map((a) => (
                    <SelectItem key={a.id}>{a.name ?? ""}</SelectItem>
                  ))}
                </Select>
                <DateInput label="On" size="sm" value={safeDate} onChange={setSafeDate} />
                <div className="text-2xl font-semibold">{safe == null ? "—" : <Money value={safe} cents={false} />}</div>
                <Button
                  size="sm"
                  variant="flat"
                  color="primary"
                  isDisabled={!safe}
                  onPress={() =>
                    startDraft({
                      description: firstCard ? `Pay ${firstCard.name}` : "Card payment",
                      kind: firstCard ? "transfer" : "out",
                      amount: safe ?? 0,
                      accountId: safeFrom,
                      toAccountId: firstCard?.id ?? null,
                      date: safeDate < today ? today : safeDate,
                    })
                  }
                >
                  Try paying it{firstCard ? " to a card" : ""}
                </Button>
              </CardBody>
            </Card>

            {/* What-ifs */}
            <Card shadow="sm">
              <CardHeader className="flex justify-between">
                <span className="font-semibold">What-ifs</span>
                {!editing && (
                  <Button size="sm" variant="flat" startContent={<FaPlus />} onPress={() => startDraft()}>
                    Add
                  </Button>
                )}
              </CardHeader>
              <CardBody className="pt-0 gap-2">
                {editing && (
                  <DraftForm
                    draft={editing}
                    accounts={activeAccounts.map((a) => ({
                      key: a.id,
                      label: a.name ?? "",
                      detail: accountTypeLabel(a),
                    }))}
                    onChange={setEditing}
                    onKeep={keepDraft}
                    onCancel={() => setEditing(null)}
                    onSave={() => void saveAsScheduled(editing)}
                    saving={savingId === editing.id}
                  />
                )}
                {drafts.length === 0 && !editing && (
                  <p className="text-sm text-default-500">
                    Try a payment before scheduling it: paying a card down, an RSU vest into brokerage, a bigger monthly transfer to savings. It shows in the balance right away; nothing is saved until
                    you say so.
                  </p>
                )}
                {drafts
                  .filter((d) => d.id !== editing?.id)
                  .map((d) => (
                    <div key={d.id} className="flex items-center gap-2 text-sm border border-default-200 rounded-md px-2 py-1.5">
                      <div className="flex-1 min-w-0">
                        <div className="truncate font-medium">{d.description}</div>
                        <div className="text-xs text-default-500 truncate">
                          {fmtDate(d.date)}
                          {d.cadence !== "ONCE" ? ` · ${CADENCE_LABELS[d.cadence].toLowerCase()}` : ""} · {accountName.get(d.accountId) ?? "?"}
                          {d.kind === "transfer" ? ` → ${accountName.get(d.toAccountId ?? "") ?? "?"}` : ""}
                          {!accounts.some((a) => a.id === d.accountId || a.id === d.toAccountId) ? " · not in this view" : ""}
                        </div>
                      </div>
                      <Money value={d.kind === "out" ? -d.amount : d.amount} sign={d.kind === "in"} cents={false} />
                      <Button isIconOnly size="sm" variant="light" aria-label="Edit" onPress={() => setEditing(d)}>
                        <FaPen />
                      </Button>
                      <Button isIconOnly size="sm" variant="light" aria-label="Save as scheduled" title="Save as scheduled" isLoading={savingId === d.id} onPress={() => void saveAsScheduled(d)}>
                        <FaSave />
                      </Button>
                      <Button isIconOnly size="sm" variant="light" aria-label="Remove" onPress={() => setDrafts(drafts.filter((x) => x.id !== d.id))}>
                        <FaTrash />
                      </Button>
                    </div>
                  ))}
                {drafts.length > 0 && <p className="text-xs text-default-400">What-ifs stay in this browser until you save or remove them.</p>}
              </CardBody>
            </Card>
          </div>
        </div>
      )}
    </FinanceShell>
  );
}

function Segmented<K extends string>({ options, value, onChange, label }: { options: Array<{ key: K; label: string }>; value: K; onChange: (k: K) => void; label: string }) {
  return (
    <div className="inline-flex rounded-md border border-default-200 overflow-hidden text-sm" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          onClick={() => onChange(o.key)}
          aria-pressed={value === o.key}
          className={`px-3 py-1.5 ${value === o.key ? "bg-primary text-primary-foreground" : "text-default-600 hover:bg-default-100"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Stat({ label, value, hint, warn }: { label: string; value: number; hint?: string; warn?: boolean }) {
  return (
    <Card shadow="sm">
      <CardBody className="py-2.5">
        <div className="text-xs text-default-500">{label}</div>
        <Money value={value} cents={false} className={`text-lg font-semibold ${warn ? "text-danger" : ""}`} />
        {hint && <div className="text-xs text-default-400">{hint}</div>}
      </CardBody>
    </Card>
  );
}

function ChartTip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{
    payload: { date: string; balance: number; rows: ForecastRow[] };
  }>;
}) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-md border border-default-200 bg-content1 px-2.5 py-1.5 text-xs shadow-md max-w-64">
      <div className="text-default-500">
        {fmtDate(p.date, {
          weekday: "short",
          month: "short",
          day: "numeric",
          year: "numeric",
        })}
      </div>
      <div className="font-semibold">
        <Money value={p.balance} />
      </div>
      {p.rows.map((r, i) => (
        <div key={i} className="flex justify-between gap-3">
          <span className="truncate">
            {r.description}
            {r.whatIf ? " (what-if)" : ""}
          </span>
          <Money value={r.toAccount ? Math.abs(r.scheduled) : r.amount} sign={!r.toAccount} />
        </div>
      ))}
    </div>
  );
}

function DraftForm({
  draft,
  accounts,
  onChange,
  onKeep,
  onCancel,
  onSave,
  saving,
}: {
  draft: CashFlowDraft;
  accounts: Array<{ key: string; label: string; detail?: string }>;
  onChange: (d: CashFlowDraft) => void;
  onKeep: () => void;
  onCancel: () => void;
  onSave: () => void;
  saving: boolean;
}) {
  const set = <K extends keyof CashFlowDraft>(k: K, v: CashFlowDraft[K]) => onChange({ ...draft, [k]: v });
  const problem = draftProblem(draft);
  return (
    <div className="flex flex-col gap-2 border border-primary-200 bg-primary-50/40 rounded-md p-2">
      <Input size="sm" label="What" placeholder="Pay Amex, RSU vest, more to savings…" value={draft.description} onValueChange={(v) => set("description", v)} autoFocus />
      <div className="flex gap-1">
        {(Object.keys(DRAFT_KIND_LABELS) as DraftKind[]).map((k) => (
          <Button key={k} size="sm" variant={draft.kind === k ? "solid" : "flat"} color={draft.kind === k ? "primary" : "default"} className="flex-1" onPress={() => set("kind", k)}>
            {DRAFT_KIND_LABELS[k]}
          </Button>
        ))}
      </div>
      <Input
        size="sm"
        label="Amount"
        type="number"
        min={0}
        value={draft.amount ? String(draft.amount) : ""}
        onValueChange={(v) => set("amount", Math.abs(Number(v)) || 0)}
        startContent={<span className="text-default-400 text-sm">$</span>}
      />
      <SearchSelect size="sm" label={draft.kind === "in" ? "Into" : "From"} value={draft.accountId} onChange={(v) => set("accountId", v)} options={accounts} />
      {draft.kind === "transfer" && (
        <SearchSelect size="sm" label="To" value={draft.toAccountId ?? ""} onChange={(v) => set("toAccountId", v || null)} options={accounts.filter((a) => a.key !== draft.accountId)} />
      )}
      <div className="grid grid-cols-2 gap-2">
        <DateInput size="sm" label={draft.cadence === "ONCE" ? "On" : "First on"} value={draft.date} onChange={(v) => set("date", v)} />
        <Select size="sm" label="Repeats" selectedKeys={[draft.cadence]} onChange={(e) => e.target.value && set("cadence", e.target.value as Cadence)}>
          {CADENCES.map((c) => (
            <SelectItem key={c}>{c === "ONCE" ? "Once" : CADENCE_LABELS[c]}</SelectItem>
          ))}
        </Select>
      </div>
      {draft.cadence !== "ONCE" && <DateInput size="sm" label="Until (optional)" value={draft.endDate ?? ""} onChange={(v) => set("endDate", v || null)} />}
      {problem && draft.description && <p className="text-xs text-warning-600">{problem}</p>}
      <div className="flex gap-2 justify-end">
        <Button size="sm" variant="light" onPress={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="flat" onPress={onKeep} isDisabled={!!problem}>
          Keep as what-if
        </Button>
        <Button size="sm" color="primary" startContent={<FaSave />} onPress={onSave} isDisabled={!!problem} isLoading={saving}>
          Save as scheduled
        </Button>
      </div>
    </div>
  );
}
