// Scheduled — bills and contributions (homeFinanceRecurring) through
// list_finance_schedules: due in the next 30 days, later, and stopped ones.
// Tap one to edit it or mark it paid by hand (save_finance_schedule
// markPaid rolls the due date one step); + adds one (ScheduleFormModal).
// The search box filters by description, category, account, person or
// amount (scheduleMatches, shared with the web page); the chips below it
// filter by whose budget, type and autopay, plus categories from a link
// (a budget line's "scheduled" opens this with ?ledger=&cat=&type=), the
// same scheduleFilterMatches the web pane uses.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams } from "expo-router";

import { callOp } from "../../../lib/ops";
import { ScheduleFormModal, type FinanceSchedule } from "../../../components/finance/ScheduleFormModal";
import { ScheduleHistorySheet } from "../../../components/finance/ScheduleHistorySheet";
import { useLinkParam } from "../../../components/useLinkParam";
import { Card, Chip, DANGER, FinanceHeader, HeaderButton, Money, WARN, fs, useFinanceAccounts, type OpResultOf } from "../../../components/finance/ui";
import { addDays, occurrencesBetween, CADENCE_LABELS, fmtCurrency, fmtDate, todayIso, type Cadence } from "../../../../lib/finance/dates";
import { isScheduleLive, nextDueAfterPaid } from "../../../../lib/finance/recurring";
import { NO_SCHEDULE_FILTERS, scheduleFilterCount, scheduleFilterMatches, scheduleMatches, type ScheduleFilters } from "../../../../lib/finance/schedule-search";
import { ledgerPeople } from "../../../../lib/finance/ledger";
import { usePeople } from "../../../lib/use-people";
import { useHideAmounts } from "../../../components/finance/hide-amounts";

type Result = OpResultOf<"list_finance_schedules">;

export default function FinanceScheduled() {
  useHideAmounts(); // redraw when the eye hides / shows amounts
  const accounts = useFinanceAccounts();
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [form, setForm] = useState<{ schedule: FinanceSchedule | null } | null>(null);
  // The schedule whose payments are open (also from a /finance/scheduled?schedule= link).
  const [historyFor, setHistoryFor] = useState<FinanceSchedule | null>(null);
  const [query, setQuery] = useState("");
  const params = useLocalSearchParams<{ ledger?: string; cat?: string; type?: string; pays?: string }>();
  const list = (v?: string) => (v ? v.split(",").filter(Boolean) : []);
  const [filters, setFilters] = useState<ScheduleFilters>(() => ({
    ...NO_SCHEDULE_FILTERS,
    ledger: params.ledger ?? "",
    cats: list(params.cat),
    types: list(params.type),
    pays: params.pays === "auto" || params.pays === "manual" ? params.pays : "",
  }));
  // A later link into the screen while it's open replaces the filters.
  useEffect(() => {
    if (params.ledger == null && params.cat == null && params.type == null && params.pays == null) return;
    setFilters({ ...NO_SCHEDULE_FILTERS, ledger: params.ledger ?? "", cats: list(params.cat), types: list(params.type), pays: params.pays === "auto" || params.pays === "manual" ? params.pays : "" });
  }, [params.ledger, params.cat, params.type, params.pays]); // eslint-disable-line react-hooks/exhaustive-deps
  const { people } = usePeople();
  const owners = useMemo(() => ledgerPeople(people as any[]), [people]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const ledgers = useMemo(() => [{ key: "household", name: "Household" }, ...owners.map((p) => ({ key: p.id, name: p.name }))], [owners]);
  const today = todayIso();

  const load = useCallback(async () => {
    const r = await callOp("list_finance_schedules", { includeInactive: true });
    if ("error" in r) return setError(r.error);
    setError(null);
    setData(r.result);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useLinkParam("schedule", !!data, (id) => {
    const s = data?.schedules.find((x) => x.id === id);
    if (s) setHistoryFor(s);
  });

  async function onRefresh() {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  const groups = useMemo(() => {
    const toName = (id: string | null) => (id ? accounts.find((a) => a.id === id)?.name : null);
    const rows = (data?.schedules ?? []).filter(
      (s) => scheduleMatches(s, query, [s.account, s.person, toName(s.toAccountId)]) && scheduleFilterMatches(s, filters, s.ledger || "household"),
    );
    const horizon = addDays(today, 30);
    // Same split as the web page: a past-due active one stays "live" until paid.
    const live = rows.filter((s) => isScheduleLive(s as any, today) || (s.active && s.nextDate && s.nextDate < today));
    const liveIds = new Set(live.map((s) => s.id));
    return {
      // Every payment in the next 30 days (a bi-weekly paycheck shows twice);
      // a later repeat is a copy dated that day, marked _repeat.
      upcoming: live
        .filter((s) => s.nextDate && s.nextDate <= horizon)
        .flatMap((s) => {
          const dates = occurrencesBetween(s, s.nextDate!, horizon);
          return (dates.length ? dates : [s.nextDate!]).map((date, i) => ({ ...s, nextDate: date, _repeat: i > 0 }));
        })
        .sort((a, b) => (a.nextDate ?? "").localeCompare(b.nextDate ?? "")),
      later: live.filter((s) => !s.nextDate || s.nextDate > horizon),
      inactive: rows.filter((s) => !liveIds.has(s.id)),
    };
  }, [data, today, query, accounts, filters]);

  function act(s: FinanceSchedule) {
    const next = s.active ? nextDueAfterPaid(s) : null;
    Alert.alert(s.description, `${fmtCurrency(s.amount, { sign: true })} · ${CADENCE_LABELS[(s.cadence ?? "MONTHLY") as Cadence] ?? s.cadence}`, [
      { text: "Payments", onPress: () => setHistoryFor(s) },
      { text: "Edit", onPress: () => setForm({ schedule: s }) },
      ...(s.active
        ? [
            {
              text: next ? `Mark paid (next ${fmtDate(next)})` : "Mark paid",
              onPress: async () => {
                const r = await callOp("save_finance_schedule", { recurringId: s.id, markPaid: true });
                if ("error" in r) Alert.alert("Couldn't mark paid", r.error);
                void load();
              },
            },
          ]
        : []),
      { text: "Cancel", style: "cancel" as const },
    ]);
  }

  const cashAccounts = accounts.filter((a) => a.active && !a.invested);

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <FinanceHeader title="Scheduled" right={<HeaderButton icon="add" onPress={() => setForm({ schedule: null })} />} />
      {!data ? (
        <View style={fs.center}>{error ? <Text style={fs.empty}>{error}</Text> : <ActivityIndicator />}</View>
      ) : (
        <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
          <Text style={[fs.muted, { paddingHorizontal: 4 }]}>
            ≈ {fmtCurrency(data.monthlyOut, { cents: false })}/month out
            {data.monthlyIn > 0 ? ` · ${fmtCurrency(data.monthlyIn, { cents: false })}/month in` : ""}
          </Text>
          {data.schedules.length > 0 && (
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search description, category, account, amount"
              placeholderTextColor="#999"
              autoCorrect={false}
              autoCapitalize="none"
              clearButtonMode="while-editing"
              style={{ backgroundColor: "#fff", borderWidth: 1, borderColor: "#e5e5e5", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, color: "#111" }}
            />
          )}
          {data.schedules.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {filters.cats.map((c) => (
                <Chip key={`cat-${c}`} label={`${c} ✕`} on onPress={() => setFilters({ ...filters, cats: filters.cats.filter((x) => x !== c) })} />
              ))}
              {owners.length > 0 &&
                ledgers.map((l) => (
                  <Chip key={`l-${l.key}`} label={l.name} on={filters.ledger === l.key} onPress={() => setFilters({ ...filters, ledger: filters.ledger === l.key ? "" : l.key })} />
                ))}
              {(
                [
                  ["EXPENSE", "Spending"],
                  ["INCOME", "Income"],
                  ["TRANSFER", "Transfers"],
                ] as const
              ).map(([t, label]) => (
                <Chip
                  key={t}
                  label={label}
                  on={filters.types.includes(t)}
                  onPress={() => setFilters({ ...filters, types: filters.types.includes(t) ? filters.types.filter((x) => x !== t) : [...filters.types, t] })}
                />
              ))}
              {(
                [
                  ["auto", "Autopay"],
                  ["manual", "By hand"],
                ] as const
              ).map(([p, label]) => (
                <Chip key={p} label={label} on={filters.pays === p} onPress={() => setFilters({ ...filters, pays: filters.pays === p ? "" : p })} />
              ))}
              {scheduleFilterCount(filters) > 0 && <Chip label="Clear" onPress={() => setFilters(NO_SCHEDULE_FILTERS)} />}
            </ScrollView>
          )}
          {(query.trim() !== "" || scheduleFilterCount(filters) > 0) && !groups.upcoming.length && !groups.later.length && !groups.inactive.length && (
            <Text style={fs.empty}>Nothing scheduled matches{query.trim() ? ` “${query.trim()}”` : " these filters"}.</Text>
          )}
          {data.schedules.length === 0 && <Text style={fs.empty}>Nothing scheduled yet. Tap + to add the mortgage, a utility or a contribution.</Text>}
          {groups.upcoming.length > 0 && (
            <Group title="Next 30 days" rows={groups.upcoming} today={today} onPress={(s) => act((data?.schedules ?? []).find((x) => x.id === s.id) ?? s)} />
          )}
          {groups.later.length > 0 && <Group title="Later" rows={groups.later} today={today} onPress={act} />}
          {groups.inactive.length > 0 && <Group title="Stopped" rows={groups.inactive} today={today} onPress={act} muted />}
        </ScrollView>
      )}
      <ScheduleHistorySheet schedule={historyFor} onClose={() => setHistoryFor(null)} onChanged={() => void load()} />
      <ScheduleFormModal
        visible={!!form}
        schedule={form?.schedule ?? null}
        accounts={cashAccounts}
        onClose={() => setForm(null)}
        onSaved={() => {
          setForm(null);
          void load();
        }}
      />
    </SafeAreaView>
  );
}

function Group({ title, rows, today, onPress, muted }: { title: string; rows: Array<FinanceSchedule & { _repeat?: boolean }>; today: string; onPress: (s: FinanceSchedule) => void; muted?: boolean }) {
  return (
    <Card title={title}>
      {rows.map((s, i) => {
        const pastDue = !s._repeat && !!s.nextDate && s.nextDate < today && s.active;
        const meta = [
          CADENCE_LABELS[(s.cadence ?? "MONTHLY") as Cadence] ?? s.cadence,
          s.category,
          s.person,
          s.account,
          s.autopay ? "autopay" : "pay by hand",
        ].filter(Boolean);
        return (
          <Pressable
            key={`${s.id}-${s.nextDate}`}
            onPress={() => onPress(s)}
            style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: i ? 10 : 0 }, i > 0 && { borderTopWidth: 1, borderTopColor: "#f0f0f0" }, muted && { opacity: 0.55 }, pressed && fs.pressed]}
          >
            <View style={{ width: 54 }}>
              <Text style={[fs.text, { fontWeight: "600" }, pastDue && { color: DANGER }]}>{s.nextDate ? fmtDate(s.nextDate) : "—"}</Text>
              {pastDue && <Text style={[fs.muted, { color: DANGER }]}>past due</Text>}
              {s._repeat && <Text style={fs.muted}>then</Text>}
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={fs.text} numberOfLines={1}>
                {s.description}
              </Text>
              <Text style={[fs.muted, !s.autopay && s.active && { color: WARN }]} numberOfLines={1}>
                {meta.join(" · ")}
              </Text>
            </View>
            <Money value={s.amount} sign />
          </Pressable>
        );
      })}
    </Card>
  );
}
