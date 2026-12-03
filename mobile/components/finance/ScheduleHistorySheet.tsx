// A scheduled transaction's payments on the phone (Scheduled → a row →
// Payments, or a /finance/scheduled?schedule= link): every transaction linked
// to it (list_finance_transactions recurringId), how much and how often it
// really came, and Unlink for a wrong match. Same summary as the web's
// window (lib/finance/schedule-history.ts). "Open in Transactions" shows
// them on the Transactions screen (?schedule=, all dates) to filter or edit.

import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";

import { callOp } from "../../lib/ops";
import { scheduleHistory } from "../../../lib/finance/schedule-history";
import { CADENCE_LABELS, fmtDate, type Cadence } from "../../../lib/finance/dates";
import { ACCENT, Card, Money, WARN, fs, type OpResultOf } from "./ui";
import type { FinanceSchedule } from "./ScheduleFormModal";

type Tx = OpResultOf<"list_finance_transactions">["transactions"][number];

export function ScheduleHistorySheet({ schedule, onClose, onChanged }: { schedule: FinanceSchedule | null; onClose: () => void; onChanged: () => void }) {
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!schedule) return;
    let live = true;
    setTxs(null);
    setError(null);
    void callOp("list_finance_transactions", { recurringId: schedule.id, limit: 500 }).then((r) => {
      if (!live) return;
      if ("error" in r) setError(r.error);
      else setTxs(r.result.transactions);
    });
    return () => {
      live = false;
    };
  }, [schedule]);

  const h = useMemo(() => (txs ? scheduleHistory(txs.map((t) => ({ ...t, accountId: t.accountId })), schedule?.amount) : null), [txs, schedule]);
  const day = (iso: string | null | undefined) => fmtDate(iso, { month: "short", day: "numeric", year: "numeric" });

  function unlink(t: Tx) {
    Alert.alert("Unlink this payment?", `${day(t.date)} · ${t.description ?? ""}\nIts category stays; the due date doesn't move back.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Unlink",
        style: "destructive",
        onPress: async () => {
          const r = await callOp("update_finance_transaction", { transactionId: t.id, unlinkSchedule: true });
          if ("error" in r) return Alert.alert("Couldn't unlink it", r.error);
          setTxs((rows) => (rows ?? []).filter((x) => x.id !== t.id));
          onChanged();
        },
      },
    ]);
  }

  const rows = h ? [...h.pending.map((t) => ({ ...t, diff: 0, gapDays: null as number | null, pending: true })), ...h.rows.map((r) => ({ ...r, pending: false }))] : [];

  return (
    <Modal visible={!!schedule} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={fs.screen}>
        <View style={[fs.rowBetween, { padding: 16, backgroundColor: "#fff" }]}>
          <Text style={[fs.cardTitle, { flex: 1 }]} numberOfLines={1}>
            Payments: {schedule?.description}
          </Text>
          <Pressable onPress={onClose} hitSlop={12}>
            <Text style={{ color: ACCENT, fontWeight: "600", fontSize: 15 }}>Done</Text>
          </Pressable>
        </View>
        {!h ? (
          <View style={fs.center}>{error ? <Text style={fs.empty}>{error}</Text> : <ActivityIndicator />}</View>
        ) : (
          <ScrollView contentContainerStyle={[fs.body, { paddingTop: 12 }]}>
            <Card>
              <View style={fs.rowBetween}>
                <View>
                  <Text style={fs.label}>Payments</Text>
                  <Text style={fs.big}>{h.count}</Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={fs.label}>Average</Text>
                  {h.average != null ? <Money value={h.average} sign style={fs.big} /> : <Text style={fs.big}>—</Text>}
                </View>
              </View>
              <Text style={fs.muted}>
                Scheduled {schedule ? CADENCE_LABELS[(schedule.cadence ?? "MONTHLY") as Cadence]?.toLowerCase() : ""}
                {h.typicalGapDays != null ? ` · comes every ${h.typicalGapDays} days` : ""}
                {h.first ? ` · ${day(h.first)} – ${day(h.last)}` : ""}
              </Text>
              <Text style={fs.muted}>
                Total <Money value={h.total} sign style={fs.muted} />. Only what was synced or imported shows here.
              </Text>
            </Card>
            {rows.length === 0 ? (
              <Text style={fs.empty}>Nothing linked yet. The sync links a posted transaction matching “{schedule?.matchPattern || schedule?.description}”.</Text>
            ) : (
              <Card>
                {rows.map((t, i) => (
                  <View key={t.id}>
                    {i > 0 && <View style={[fs.divider, { marginBottom: 8 }]} />}
                    <Pressable
                      onPress={() => {
                        onClose();
                        router.push({ pathname: "/finance/transactions", params: { tx: t.id } });
                      }}
                      onLongPress={() => unlink(t)}
                      style={({ pressed }) => [fs.rowBetween, pressed && fs.pressed]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={fs.text} numberOfLines={1}>
                          {day(t.date)} · {t.description ?? "—"}
                        </Text>
                        <Text style={fs.muted} numberOfLines={1}>
                          {t.account ?? ""}
                          {t.pending ? " · pending" : ""}
                          {t.gapDays != null ? ` · ${t.gapDays} days after the one before` : ""}
                        </Text>
                      </View>
                      <View style={{ alignItems: "flex-end" }}>
                        <Money value={t.amount} sign />
                        {t.diff !== 0 && (
                          <Text style={[fs.muted, { color: WARN }]}>
                            {t.diff > 0 ? "+" : "−"}${Math.abs(t.diff).toFixed(2)} vs scheduled
                          </Text>
                        )}
                      </View>
                    </Pressable>
                  </View>
                ))}
                <Text style={fs.muted}>Tap a payment to open it; press and hold to unlink a wrong match.</Text>
                <Pressable
                  onPress={() => {
                    if (!schedule) return;
                    onClose();
                    router.push({ pathname: "/finance/transactions", params: { schedule: schedule.id, title: "Payments" } });
                  }}
                  hitSlop={8}
                >
                  <Text style={{ color: ACCENT, fontWeight: "600" }}>Open in Transactions</Text>
                </Pressable>
              </Card>
            )}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}
