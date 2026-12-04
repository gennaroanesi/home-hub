// Investment changes — the web's Finance → Investment changes on the phone:
// every change in shares in the investment accounts, by day, from the daily
// position history (list_finance_position_changes). Shares that arrived or
// left with nothing to explain them wait for an answer; an RSU vest is
// confirmed with its shares and value (the statement's), which records it
// as income and moves its sales off income (review_finance_position_change;
// Undo = clear_finance_position_review). Rules: lib/finance/position-review.ts.

import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp } from "../../../lib/ops";
import { Card, Chip, FinanceHeader, GOOD, DANGER, WARN, ACCENT, Money, fs, type OpResultOf } from "../../../components/finance/ui";
import { Input } from "../../../components/finance/form";
import { useHideAmounts } from "../../../components/finance/hide-amounts";
import { addDays, fmtCurrency, fmtDate, todayIso } from "../../../../lib/finance/dates";
import { GUESS_LABEL, KIND_LABEL, dayBulkAnswers, groupByDay, kindsFor, type ReviewKind } from "../../../../lib/finance/position-review";

type Change = OpResultOf<"list_finance_position_changes">["changes"][number];

const fmtShares = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, "").replace(/\.$/, ""));
const keyOf = (c: Change) => `${c.accountId}|${c.holdingKey}|${c.toDate}`;
const MAIN_IN: ReviewKind[] = ["VEST", "BUY", "MOVED_IN", "IGNORE"];
const MAIN_OUT: ReviewKind[] = ["SELL", "MOVED_OUT", "IGNORE"];

export default function InvestmentChanges() {
  useHideAmounts();
  const [changes, setChanges] = useState<Change[]>([]);
  const [all, setAll] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await callOp("list_finance_position_changes", { from: addDays(todayIso(), -365) });
    setLoading(false);
    setRefreshing(false);
    if ("error" in r) return Alert.alert("Couldn't load the changes", r.error);
    setChanges(r.result.changes);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const accounts = [...new Map(changes.map((c) => [c.accountId, c.account])).entries()];
  const visible = changes.filter((c) => (!accountId || c.accountId === accountId) && (all || c.open || !!c.review));
  const days = groupByDay(visible);
  const open = changes.filter((c) => c.open && (!accountId || c.accountId === accountId)).length;

  async function answer(c: Change, kind: ReviewKind, numbers: { shares?: number; price?: number; value?: number } = {}) {
    setBusy(keyOf(c));
    const r = await callOp("review_finance_position_change", { accountId: c.accountId, holdingKey: c.holdingKey, date: c.toDate, kind, ...numbers });
    setBusy(null);
    if ("error" in r) return Alert.alert("Couldn't save", r.error);
    if (kind === "VEST") {
      const moved = r.result.salesRetagged.length;
      Alert.alert("RSU vest recorded", `${fmtCurrency(r.result.value)} counts as income.${moved ? ` ${moved} sale${moved === 1 ? "" : "s"} after it no longer count as income.` : ""}`);
    }
    await load();
  }

  async function answerAll(list: Change[], kind: ReviewKind) {
    setBusy("bulk");
    for (const c of list) {
      const r = await callOp("review_finance_position_change", { accountId: c.accountId, holdingKey: c.holdingKey, date: c.toDate, kind });
      if ("error" in r) {
        Alert.alert(`Couldn't save ${c.ticker ?? c.holdingKey}`, r.error);
        break;
      }
    }
    setBusy(null);
    await load();
  }

  async function undo(c: Change) {
    setBusy(keyOf(c));
    const r = await callOp("clear_finance_position_review", { accountId: c.accountId, holdingKey: c.holdingKey, date: c.toDate });
    setBusy(null);
    if ("error" in r) return Alert.alert("Couldn't undo", r.error);
    await load();
  }

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <FinanceHeader title="Investments" />
      <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), void load())} />}>
        <View style={fs.chipRow}>
          <Chip label={`To review${open ? ` · ${open}` : ""}`} on={!all} onPress={() => setAll(false)} />
          <Chip label="All changes" on={all} onPress={() => setAll(true)} />
        </View>
        {accounts.length > 1 && (
          <View style={fs.chipRow}>
            <Chip label="All accounts" on={!accountId} onPress={() => setAccountId(null)} />
            {accounts.map(([id, name]) => (
              <Chip key={id} label={name} on={accountId === id} onPress={() => setAccountId(id)} />
            ))}
          </View>
        )}
        <Text style={fs.muted}>
          Shares that arrived or left with no cash to explain them wait here. An RSU vest is recorded as income at the value you confirm (the statement&apos;s), and the sales after it stop counting as income.
        </Text>
        {loading ? (
          <ActivityIndicator style={{ marginTop: 24 }} />
        ) : days.length === 0 ? (
          <Text style={fs.empty}>{all ? "No changes in shares in the last year." : "Nothing to review."}</Text>
        ) : (
          days.map((d) => (
            <Card key={d.date} style={{ gap: 0 }}>
              <View style={[fs.rowBetween, { marginBottom: 4 }]}>
                <Text style={fs.cardTitle}>{fmtDate(d.date, { month: "short", day: "numeric", year: "numeric" })}</Text>
                {d.open > 0 && <Text style={[fs.muted, { color: WARN, fontWeight: "600" }]}>{d.open} to review</Text>}
              </View>
              {dayBulkAnswers(d.changes).length > 0 && (
                <View style={[fs.chipRow, { marginBottom: 6 }]}>
                  {dayBulkAnswers(d.changes).map((b) => (
                    <Chip key={b.kind} label={busy === "bulk" ? "Saving…" : b.label} onPress={busy ? undefined : () => void answerAll(b.changes, b.kind)} />
                  ))}
                </View>
              )}
              {d.changes.map((c, i) => (
                <View key={keyOf(c)}>
                  {i > 0 && <View style={[fs.divider, { marginVertical: 8 }]} />}
                  <ChangeRow c={c} busy={busy === keyOf(c)} onAnswer={answer} onUndo={undo} />
                </View>
              ))}
            </Card>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ChangeRow({ c, busy, onAnswer, onUndo }: { c: Change; busy: boolean; onAnswer: (c: Change, k: ReviewKind, n?: { shares?: number; price?: number; value?: number }) => Promise<void>; onUndo: (c: Change) => Promise<void> }) {
  const [vesting, setVesting] = useState(false);
  const [changing, setChanging] = useState(false);
  const rising = c.delta > 0;
  const answered = c.review;
  const main = rising ? MAIN_IN : MAIN_OUT;
  const others = kindsFor(c.delta).filter((k) => !main.includes(k));

  function pickOther() {
    Alert.alert("What was it?", undefined, [...others.map((k) => ({ text: KIND_LABEL[k], onPress: () => void onAnswer(c, k) })), { text: "Cancel", style: "cancel" as const }]);
  }

  return (
    <View style={{ gap: 6 }}>
      <View style={[fs.rowBetween, { alignItems: "baseline" }]}>
        <Text style={[fs.text, { fontWeight: "600" }]}>
          {c.ticker ?? c.holdingKey.replace(/^FUND:/, "")}{" "}
          <Text style={{ color: rising ? GOOD : DANGER, fontWeight: "500" }}>
            {rising ? "+" : "−"}
            {fmtShares(Math.abs(c.delta))} sh
          </Text>
        </Text>
        {c.value != null && <Money value={c.value} cents={false} />}
      </View>
      <Text style={fs.muted}>
        {c.account} · {fmtShares(c.before)} → {fmtShares(c.after)}
        {c.price != null ? ` · ${fmtCurrency(c.price)} a share that day` : ""}
      </Text>
      <View style={[fs.chipRow, { alignItems: "center", gap: 6 }]}>
        <View style={[fs.pill, answered ? { backgroundColor: "#e6f0ea" } : c.open ? { backgroundColor: "#fbf0dc" } : null]}>
          <Text style={[fs.pillText, answered ? { color: GOOD } : c.open ? { color: WARN } : null]}>
            {answered
              ? `${KIND_LABEL[answered.kind]}${answered.kind === "VEST" && answered.value != null ? ` · ${fmtCurrency(answered.value)}` : ""}`
              : `${GUESS_LABEL[c.guess]}${c.guess === "EXCHANGE" && c.exchangedWith ? ` with ${c.exchangedWith.replace(/^FUND:/, "")}` : ""}`}
          </Text>
        </View>
        {answered ? (
          <Pressable onPress={() => void onUndo(c)} disabled={busy} hitSlop={8}>
            <Text style={fs.link}>Undo</Text>
          </Pressable>
        ) : !c.open && !changing ? (
          <Pressable onPress={() => setChanging(true)} hitSlop={8}>
            <Text style={fs.link}>Change</Text>
          </Pressable>
        ) : null}
      </View>
      {c.cash.map((r) => (
        <Text key={r.id} style={fs.muted} numberOfLines={1}>
          {fmtDate(r.date)} · {fmtCurrency(r.amount)} · {r.description}
        </Text>
      ))}
      {answered?.kind === "VEST" && answered.salesRetagged > 0 && <Text style={fs.muted}>{answered.salesRetagged} sale(s) after it moved off income</Text>}
      {c.open && c.noCashRows.length > 0 && <Text style={fs.muted}>The bank shows {c.noCashRows.length} $0 row(s) for it: shares deposited</Text>}
      {!c.cashHistory && !answered && <Text style={[fs.muted, { color: "#aaa" }]}>Before this account&apos;s cash history starts</Text>}

      {(c.open || changing) && !answered && !vesting && (
        <View style={fs.chipRow}>
          {main.map((k) => (
            <Chip key={k} label={KIND_LABEL[k]} on={k === "VEST"} color={k === "VEST" ? ACCENT : undefined} onPress={busy ? undefined : () => (k === "VEST" ? setVesting(true) : void onAnswer(c, k))} />
          ))}
          {others.length > 0 && <Chip label="Other…" onPress={busy ? undefined : pickOther} />}
        </View>
      )}
      {vesting && !answered && <VestForm c={c} busy={busy} onCancel={() => setVesting(false)} onConfirm={(n) => onAnswer(c, "VEST", n).then(() => setVesting(false))} />}
    </View>
  );
}

function VestForm({ c, busy, onCancel, onConfirm }: { c: Change; busy: boolean; onCancel: () => void; onConfirm: (n: { shares: number; price: number; value: number }) => Promise<void> }) {
  const [shares, setShares] = useState(String(Math.abs(c.delta)));
  const [price, setPrice] = useState(c.price != null ? c.price.toFixed(2) : "");
  const [value, setValue] = useState(c.value != null ? c.value.toFixed(2) : "");
  const n = { shares: parseFloat(shares), price: parseFloat(price), value: parseFloat(value) };
  const ok = n.shares > 0 && n.price > 0 && n.value > 0;

  const fromShares = (s: string) => {
    setShares(s);
    const v = parseFloat(s) * n.price;
    if (Number.isFinite(v)) setValue(v.toFixed(2));
  };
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

  return (
    <View style={{ gap: 6, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: "#eee" }}>
      <Text style={[fs.text, { fontWeight: "600" }]}>RSU vest</Text>
      {[
        ["Shares received", shares, fromShares],
        ["Price per share (vest FMV)", price, fromPrice],
        ["Value", value, fromValue],
      ].map(([label, v, set]) => (
        <View key={label as string} style={[fs.rowBetween, { gap: 12 }]}>
          <Text style={fs.textFlex}>{label as string}</Text>
          <Input value={v as string} onChangeText={set as (s: string) => void} keyboardType="decimal-pad" style={{ width: 130, textAlign: "right" }} />
        </View>
      ))}
      <Text style={fs.muted}>The statement has the vest&apos;s value; the price shown is that day&apos;s close.{ok ? ` Adds ${fmtCurrency(n.value)} as RSU income.` : ""}</Text>
      <View style={[fs.rowBetween, { justifyContent: "flex-end", gap: 16 }]}>
        <Pressable onPress={onCancel} hitSlop={8}>
          <Text style={[fs.link, { color: "#888" }]}>Cancel</Text>
        </Pressable>
        <Pressable onPress={() => ok && !busy && void onConfirm(n)} hitSlop={8} disabled={!ok || busy}>
          {busy ? <ActivityIndicator /> : <Text style={[fs.link, !ok && { color: "#bbb" }]}>Confirm vest</Text>}
        </Pressable>
      </View>
    </View>
  );
}
