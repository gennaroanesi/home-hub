// Cash flow on the phone: the web page's /finance/cash-flow on the same
// engine (lib/finance/cash-forecast.ts, lib/finance/cash-flow-drafts.ts):
// which accounts (checking / + savings / everything owned / picked), how far
// (30 days to a year), today's balance and every scheduled payment with the
// balance after it, a chart, "safe to pay", and what-ifs that run through
// the forecast live and are saved as real schedules when decided. What-ifs
// stay on this phone (AsyncStorage) until saved; the web keeps its own.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Svg, { Circle, Line, Polyline } from "react-native-svg";

import { callOp } from "../../../lib/ops";
import { ACCENT, Card, Chip, DANGER, FinanceHeader, HeaderButton, Money, WARN, fs, openFinance } from "../../../components/finance/ui";
import { DateField, Field, FormSheet, Input, cleanAmount } from "../../../components/finance/form";
import { useChipSearch } from "../../../components/ChipSearch";
import { cashForecast, safeToPay, type ForecastRow } from "../../../../lib/finance/cash-forecast";
import { CADENCES, CADENCE_LABELS, addDays, fmtCurrency, fmtDate, todayIso, type Cadence } from "../../../../lib/finance/dates";
import {
  CASH_FLOW_VIEWS,
  DRAFT_KIND_LABELS,
  accountsForView,
  draftProblem,
  draftToSchedule,
  draftToScheduleInput,
  type CashFlowDraft,
  type CashFlowView,
  type DraftKind,
} from "../../../../lib/finance/cash-flow-drafts";

const VIEW_LABELS: Record<CashFlowView, string> = { checking: "Checking", savings: "+ Savings", everything: "Everything", custom: "Pick" };
const HORIZONS = [30, 90, 180, 365] as const;
const HORIZON_LABELS: Record<number, string> = { 30: "30 days", 90: "3 months", 180: "6 months", 365: "1 year" };
const DRAFTS_KEY = "hh:cash-flow:what-ifs";
const PREFS_KEY = "hh:cash-flow:prefs";
import { useHideAmounts } from "../../../components/finance/hide-amounts";

type Account = { id: string; name: string; type: string | null; active: boolean; currentBalance: number; minBalance: number | null };

export default function CashFlow() {
  useHideAmounts(); // redraw when the eye hides / shows amounts
  const today = todayIso();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // View and horizon are remembered on this phone.
  const [view, setView] = useState<CashFlowView>("checking");
  const [picked, setPicked] = useState<string[]>([]);
  const [days, setDays] = useState<number>(90);
  useEffect(() => {
    AsyncStorage.getItem(PREFS_KEY)
      .then((raw) => {
        const p = raw ? JSON.parse(raw) : null;
        if (p && (CASH_FLOW_VIEWS as readonly string[]).includes(p.view)) setView(p.view);
        if (p && Array.isArray(p.picked)) setPicked(p.picked);
        if (p && (HORIZONS as readonly number[]).includes(p.days)) setDays(p.days);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    AsyncStorage.setItem(PREFS_KEY, JSON.stringify({ view, picked, days })).catch(() => {});
  }, [view, picked, days]);

  const [drafts, setDraftsState] = useState<CashFlowDraft[]>([]);
  useEffect(() => {
    AsyncStorage.getItem(DRAFTS_KEY)
      .then((raw) => setDraftsState(raw ? JSON.parse(raw) : []))
      .catch(() => {});
  }, []);
  const setDrafts = (next: CashFlowDraft[]) => {
    setDraftsState(next);
    AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify(next)).catch(() => {});
  };
  const [editing, setEditing] = useState<CashFlowDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const [sum, sch] = await Promise.all([callOp("get_finance_summary", { ledger: "all" }), callOp("list_finance_schedules", {})]);
    if ("error" in sum) return setError(sum.error);
    if ("error" in sch) return setError(sch.error);
    setError(null);
    setAccounts(sum.result.accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, active: true, currentBalance: a.balance ?? 0, minBalance: a.minBalance ?? null })));
    setSchedules(sch.result.schedules);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const all = accounts ?? [];
  const inView = useMemo(() => accountsForView(all, view, picked), [all, view, picked]);
  const live = useMemo(() => drafts.filter((d) => !draftProblem(d)), [drafts]);
  const f = useMemo(() => cashForecast(inView, [...schedules, ...live.map(draftToSchedule)], today, days), [inView, schedules, live, today, days]);
  const dip = f.rows.find((r) => r.low);
  const nameOf = (id: string | null | undefined) => all.find((a) => a.id === id)?.name ?? "?";

  // Safe to pay.
  const [safeFrom, setSafeFrom] = useState("");
  const [safeDate, setSafeDate] = useState(today);
  const from = inView.some((a) => a.id === safeFrom) ? safeFrom : (inView.find((a) => a.type === "CHECKING")?.id ?? inView[0]?.id ?? "");
  const safe = from ? safeToPay(f, inView, from, safeDate < today ? today : safeDate) : null;
  const card = all.find((a) => a.type === "CREDIT");

  function newDraft(patch: Partial<CashFlowDraft> = {}) {
    setEditing({
      id: `whatif-${Date.now().toString(36)}`,
      description: "",
      kind: "out",
      amount: 0,
      accountId: inView.find((a) => a.type === "CHECKING")?.id ?? all[0]?.id ?? "",
      toAccountId: null,
      date: addDays(today, 1),
      cadence: "ONCE",
      endDate: null,
      ...patch,
    });
  }
  function keep(d: CashFlowDraft) {
    const problem = draftProblem(d);
    if (problem) return Alert.alert(problem);
    setDrafts(drafts.some((x) => x.id === d.id) ? drafts.map((x) => (x.id === d.id ? d : x)) : [...drafts, d]);
    setEditing(null);
  }
  async function saveAsScheduled(d: CashFlowDraft) {
    const problem = draftProblem(d);
    if (problem) return Alert.alert(problem);
    setSaving(true);
    const r = await callOp("save_finance_schedule", draftToScheduleInput(d));
    setSaving(false);
    if ("error" in r) return Alert.alert("Couldn't save", r.error);
    setDrafts(drafts.filter((x) => x.id !== d.id));
    setEditing(null);
    await load();
    Alert.alert("Scheduled", `${d.description} is on the Scheduled screen now; the sync links the real payment.`);
  }

  // Months: the first two open on a long horizon, the rest folded.
  const months = useMemo(() => {
    const out: Array<{ key: string; rows: ForecastRow[]; end: number }> = [];
    for (const r of f.rows) {
      const key = r.date.slice(0, 7);
      let m = out[out.length - 1];
      if (!m || m.key !== key) out.push((m = { key, rows: [], end: r.balance }));
      m.rows.push(r);
      m.end = r.balance;
    }
    return out;
  }, [f]);
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const isOpen = (key: string, i: number) => (days <= 90 || i < 2) !== toggled.has(key);

  const pickSearch = useChipSearch(all, (a) => a.name, (a) => picked.includes(a.id));

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <FinanceHeader title="Cash flow" right={<HeaderButton icon="add" onPress={() => newDraft()} />} />
      {accounts == null && !error ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
          {error && <Text style={[fs.text, fs.danger]}>{error}</Text>}

          <View style={fs.chipRow}>
            {CASH_FLOW_VIEWS.map((v) => (
              <Chip key={v} label={VIEW_LABELS[v]} on={view === v} onPress={() => setView(v)} />
            ))}
          </View>
          {view === "custom" && (
            <View style={{ gap: 6 }}>
              {pickSearch.box}
              <View style={fs.chipRow}>
                {pickSearch.shown.map((a) => (
                  <Chip key={a.id} label={a.name} on={picked.includes(a.id)} onPress={() => setPicked(picked.includes(a.id) ? picked.filter((x) => x !== a.id) : [...picked, a.id])} />
                ))}
              </View>
            </View>
          )}
          <View style={fs.chipRow}>
            {HORIZONS.map((d) => (
              <Chip key={d} label={HORIZON_LABELS[d]} on={days === d} onPress={() => setDays(d)} />
            ))}
          </View>

          {inView.length === 0 ? (
            <Text style={fs.empty}>No accounts in this view{view === "custom" ? ": pick some above." : "."}</Text>
          ) : (
            <>
              <Card>
                <View style={fs.rowBetween}>
                  <Stat label="Today" value={f.start} hint={`${inView.length} account${inView.length === 1 ? "" : "s"}`} />
                  <Stat label="Lowest" value={f.lowest?.balance ?? f.start} hint={f.lowest ? fmtDate(f.lowest.date) : ""} warn={f.rows.some((r) => r.totalLow)} />
                  <Stat label={`In ${HORIZON_LABELS[days]}`} value={f.end} hint="" />
                </View>
                {dip && (
                  <Text style={[fs.muted, { color: WARN }]}>
                    {dip.lowAccount
                      ? `${dip.lowAccount.name} drops to ${fmtCurrency(dip.lowAccount.balance, { cents: false })} on ${fmtDate(dip.date)} (${dip.description}), below its ${fmtCurrency(dip.lowAccount.min, { cents: false })} minimum`
                      : `Drops to ${fmtCurrency(dip.balance, { cents: false })} on ${fmtDate(dip.date)} (${dip.description}), below ${f.buffer > 0 ? `the ${fmtCurrency(f.buffer, { cents: false })} buffer` : "zero"}`}
                  </Text>
                )}
                <BalanceChart start={f.start} rows={f.rows} fromIso={f.fromIso} toIso={f.toIso} buffer={f.buffer} />
              </Card>

              <Card title="Safe to pay">
                <Text style={fs.muted}>The most that can leave an account that day without any later point dipping below its minimum (or the buffer).</Text>
                <View style={fs.chipRow}>
                  {inView.map((a) => (
                    <Chip key={a.id} label={a.name} on={from === a.id} onPress={() => setSafeFrom(a.id)} />
                  ))}
                </View>
                <DateField value={safeDate} onChange={(v) => setSafeDate(v || today)} />
                <View style={fs.rowBetween}>
                  <Text style={fs.big}>{safe == null ? "—" : fmtCurrency(safe, { cents: false })}</Text>
                  {!!safe && (
                    <Pressable
                      onPress={() =>
                        newDraft({
                          description: card ? `Pay ${card.name}` : "Card payment",
                          kind: card ? "transfer" : "out",
                          amount: safe,
                          accountId: from,
                          toAccountId: card?.id ?? null,
                          date: safeDate < today ? today : safeDate,
                        })
                      }
                      hitSlop={8}
                    >
                      <Text style={fs.link}>Try paying it{card ? " to a card" : ""} ›</Text>
                    </Pressable>
                  )}
                </View>
              </Card>

              <Card title="What-ifs" link="Add" onLink={() => newDraft()}>
                {drafts.length === 0 ? (
                  <Text style={fs.muted}>Try a payment before scheduling it: paying a card down, an RSU sale, more to savings. It shows in the balance right away; nothing is saved until you say so.</Text>
                ) : (
                  drafts.map((d) => (
                    <Pressable key={d.id} onPress={() => setEditing(d)} style={({ pressed }) => [fs.rowBetween, pressed && fs.pressed]}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={fs.text} numberOfLines={1}>
                          {d.description || "(no name)"}
                        </Text>
                        <Text style={fs.muted} numberOfLines={1}>
                          {fmtDate(d.date)}
                          {d.cadence !== "ONCE" ? ` · ${CADENCE_LABELS[d.cadence].toLowerCase()}` : ""} · {nameOf(d.accountId)}
                          {d.kind === "transfer" ? ` → ${nameOf(d.toAccountId)}` : ""}
                        </Text>
                      </View>
                      <Money value={d.kind === "out" ? -d.amount : d.amount} sign={d.kind === "in"} cents={false} />
                    </Pressable>
                  ))
                )}
              </Card>

              <Card title="Payments" link="Scheduled" onLink={() => openFinance("scheduled")}>
                {months.length === 0 && <Text style={fs.muted}>Nothing scheduled in these accounts through {fmtDate(f.toIso)}.</Text>}
                {months.map((m, i) => (
                  <View key={m.key} style={{ gap: 4 }}>
                    <Pressable
                      onPress={() =>
                        setToggled((prev) => {
                          const next = new Set(prev);
                          if (next.has(m.key)) next.delete(m.key);
                          else next.add(m.key);
                          return next;
                        })
                      }
                      style={[fs.rowBetween, { paddingTop: i ? 8 : 0 }]}
                    >
                      <Text style={fs.label}>
                        {isOpen(m.key, i) ? "▾" : "▸"} {fmtDate(`${m.key}-01`, { month: "long", year: "numeric" })}
                        {!isOpen(m.key, i) ? ` · ${m.rows.length}` : ""}
                      </Text>
                      <Text style={[fs.muted, m.rows.some((r) => r.low) && { color: WARN }]}>ends {fmtCurrency(m.end, { cents: false })}</Text>
                    </Pressable>
                    {isOpen(m.key, i) &&
                      m.rows.map((r, j) => (
                        <View key={`${r.recurringId}-${r.date}-${j}`} style={[fs.rowBetween, r.whatIf && { backgroundColor: "#f3f1ef", borderRadius: 6, paddingHorizontal: 4 }]}>
                          <Text style={[fs.muted, { width: 46 }, r.overdue && { color: WARN }]}>{r.overdue ? "Due" : fmtDate(r.date)}</Text>
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={fs.text} numberOfLines={1}>
                              {r.description}
                              {r.whatIf ? " · what-if" : ""}
                            </Text>
                            <Text style={[fs.muted, r.lowAccount && { color: WARN }]} numberOfLines={1}>
                              {r.lowAccount
                                ? `${r.lowAccount.name} → ${fmtCurrency(r.lowAccount.balance, { cents: false })} (min ${fmtCurrency(r.lowAccount.min, { cents: false })})`
                                : r.toAccount
                                  ? `${r.account} → ${r.toAccount} · ${fmtCurrency(Math.abs(r.scheduled), { cents: false })}`
                                  : `${r.amount > 0 ? "+" : ""}${fmtCurrency(r.amount, { cents: false })}${inView.length > 1 ? ` · ${r.account}` : ""}`}
                            </Text>
                          </View>
                          <Text style={[fs.money, { fontWeight: "600" }, r.totalLow && { color: DANGER }]}>{fmtCurrency(r.balance, { cents: false })}</Text>
                        </View>
                      ))}
                  </View>
                ))}
              </Card>
            </>
          )}
        </ScrollView>
      )}

      {editing && (
        <DraftSheet
          draft={editing}
          accounts={all}
          busy={saving}
          onChange={setEditing}
          onClose={() => setEditing(null)}
          onKeep={() => keep(editing)}
          onSchedule={() => void saveAsScheduled(editing)}
          onRemove={drafts.some((d) => d.id === editing.id) ? () => (setDrafts(drafts.filter((d) => d.id !== editing.id)), setEditing(null)) : undefined}
        />
      )}
    </SafeAreaView>
  );
}

function Stat({ label, value, hint, warn }: { label: string; value: number; hint: string; warn?: boolean }) {
  return (
    <View style={{ flex: 1, gap: 1 }}>
      <Text style={fs.muted}>{label}</Text>
      <Text style={[fs.money, { fontSize: 17, fontWeight: "600" }, warn && { color: DANGER }]}>{fmtCurrency(value, { cents: false })}</Text>
      {!!hint && <Text style={fs.muted}>{hint}</Text>}
    </View>
  );
}

/** The total over time as a step line, the buffer dashed, what-ifs as open circles. */
function BalanceChart({ start, rows, fromIso, toIso, buffer }: { start: number; rows: ForecastRow[]; fromIso: string; toIso: string; buffer: number }) {
  const [w, setW] = useState(0);
  const h = 120;
  const t = (iso: string) => new Date(`${iso}T12:00:00Z`).getTime();
  const t0 = t(fromIso);
  const span = Math.max(1, t(toIso) - t0);
  const values = [start, ...rows.map((r) => r.balance), ...(buffer > 0 ? [buffer] : [])];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = (hi - lo) * 0.1 || 1;
  const y = (v: number) => h - 4 - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * (h - 8);
  const x = (iso: string) => (Math.max(0, t(iso) - t0) / span) * w;
  const pts: string[] = [`0,${y(start)}`];
  let cur = start;
  for (const r of rows) {
    pts.push(`${x(r.date)},${y(cur)}`, `${x(r.date)},${y(r.balance)}`);
    cur = r.balance;
  }
  pts.push(`${w},${y(cur)}`);
  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ height: h }}>
      {w > 0 && (
        <Svg width={w} height={h}>
          {buffer > 0 && <Line x1={0} x2={w} y1={y(buffer)} y2={y(buffer)} stroke="#f5a524" strokeDasharray="4 4" strokeWidth={1} />}
          <Polyline points={pts.join(" ")} fill="none" stroke={ACCENT} strokeWidth={2} />
          {rows
            .filter((r) => r.whatIf)
            .map((r, i) => (
              <Circle key={i} cx={x(r.date)} cy={y(r.balance)} r={4} fill="#fff" stroke={ACCENT} strokeWidth={2} />
            ))}
        </Svg>
      )}
    </View>
  );
}

function DraftSheet({
  draft,
  accounts,
  busy,
  onChange,
  onClose,
  onKeep,
  onSchedule,
  onRemove,
}: {
  draft: CashFlowDraft;
  accounts: Account[];
  busy: boolean;
  onChange: (d: CashFlowDraft) => void;
  onClose: () => void;
  onKeep: () => void;
  onSchedule: () => void;
  onRemove?: () => void;
}) {
  const set = <K extends keyof CashFlowDraft>(k: K, v: CashFlowDraft[K]) => onChange({ ...draft, [k]: v });
  const [amountText, setAmountText] = useState(draft.amount ? String(draft.amount) : "");
  const fromSearch = useChipSearch(accounts, (a) => a.name, (a) => a.id === draft.accountId);
  const toSearch = useChipSearch(
    accounts.filter((a) => a.id !== draft.accountId),
    (a) => a.name,
    (a) => a.id === draft.toAccountId,
  );
  const problem = draftProblem(draft);
  return (
    <FormSheet visible title="What-if" onClose={onClose} onSave={onKeep} busy={busy} canSave={!problem}>
      <Field label="What">
        <Input value={draft.description} onChangeText={(v) => set("description", v)} placeholder="Pay Amex, RSU sale, more to savings…" autoFocus={!draft.description} />
      </Field>
      <View style={fs.chipRow}>
        {(Object.keys(DRAFT_KIND_LABELS) as DraftKind[]).map((k) => (
          <Chip key={k} label={DRAFT_KIND_LABELS[k]} on={draft.kind === k} onPress={() => set("kind", k)} />
        ))}
      </View>
      <Field label="Amount">
        <Input
          value={amountText}
          onChangeText={(v) => {
            const c = cleanAmount(v);
            setAmountText(c);
            set("amount", Math.abs(Number(c)) || 0);
          }}
          keyboardType="decimal-pad"
          placeholder="$"
        />
      </Field>
      <Field label={draft.kind === "in" ? "Into" : "From"}>
        {fromSearch.box}
        <View style={fs.chipRow}>
          {fromSearch.shown.map((a) => (
            <Chip key={a.id} label={a.name} on={draft.accountId === a.id} onPress={() => set("accountId", a.id)} />
          ))}
        </View>
      </Field>
      {draft.kind === "transfer" && (
        <Field label="To">
          {toSearch.box}
          <View style={fs.chipRow}>
            {toSearch.shown.map((a) => (
              <Chip key={a.id} label={a.name} on={draft.toAccountId === a.id} onPress={() => set("toAccountId", a.id)} />
            ))}
          </View>
        </Field>
      )}
      <Field label={draft.cadence === "ONCE" ? "On" : "First on"}>
        <DateField value={draft.date} onChange={(v) => set("date", v)} />
      </Field>
      <Field label="Repeats">
        <View style={fs.chipRow}>
          {CADENCES.map((c) => (
            <Chip key={c} label={c === "ONCE" ? "Once" : CADENCE_LABELS[c as Cadence]} on={draft.cadence === c} onPress={() => set("cadence", c as Cadence)} />
          ))}
        </View>
      </Field>
      {draft.cadence !== "ONCE" && (
        <Field label="Until (optional)">
          <DateField value={draft.endDate ?? ""} onChange={(v) => set("endDate", v || null)} placeholder="No end" clearable />
        </Field>
      )}
      {problem && draft.description ? <Text style={[fs.muted, { color: WARN }]}>{problem}</Text> : null}
      <Text style={fs.muted}>Save keeps it as a what-if on this phone.</Text>
      <Pressable onPress={onSchedule} disabled={!!problem || busy} style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 10 }, (pressed || !!problem) && fs.pressed]}>
        <Ionicons name="calendar-outline" size={18} color={ACCENT} />
        <Text style={fs.link}>Save as scheduled</Text>
      </Pressable>
      {onRemove && (
        <Pressable onPress={onRemove} style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 }, pressed && fs.pressed]}>
          <Ionicons name="trash-outline" size={18} color={DANGER} />
          <Text style={[fs.link, { color: DANGER }]}>Remove this what-if</Text>
        </Pressable>
      )}
    </FormSheet>
  );
}
