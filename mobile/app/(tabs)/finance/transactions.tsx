// Transactions — search, filter and sort household transactions
// (list_finance_transactions, rules in lib/finance/tx-filter.ts) for a month
// or custom dates, with In / Out / Net of everything that matches. The filter
// button opens TransactionFiltersSheet (accounts, categories, contributors,
// budget, spend group, direction, needs-a-category, sort); what's on shows as
// chips under the search, each removable. Pull to refresh, tap one to edit its
// category, person, spend group, notes, itemization or add a rule, or delete a
// manual one (TransactionEditModal). "Select" turns taps into picks and "Edit N"
// sets category / spend group / budget on all of them (TransactionBulkModal);
// + adds one by hand on an account SimpleFIN doesn't sync
// (TransactionAddModal), like the web. Opened from the overview
// (?uncategorized=1), a budget line (?categories=A,B&month=…&title=…), an
// account (?accountId=…) or a schedule's payments (?schedule=<recurringId>:
// all its payments, all dates). Invested accounts' rows only show when that
// account is picked, like the web.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, Text, TextInput, View, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp } from "../../../lib/ops";
import { NO_FILTERS, SORT_LABELS, TransactionFiltersSheet, activeFilterCount, type TxFilters } from "../../../components/finance/TransactionFiltersSheet";
import { usePeople } from "../../../lib/use-people";
import { financePeople, ledgerPeople } from "../../../../lib/finance/ledger";
import { TransactionEditModal, type FinanceTx } from "../../../components/finance/TransactionEditModal";
import { useSpendGroups } from "../../../components/finance/SpendGroupField";
import { ImportCsvSheet } from "../../../components/finance/ImportCsvSheet";
import { ACCENT, Chip, FinanceHeader, Money, WARN, fs, useFinanceAccounts, type OpResultOf } from "../../../components/finance/ui";
import { addDays, fmtDate, monthRange, shiftMonth, todayIso } from "../../../../lib/finance/dates";
import { UNCATEGORIZED } from "../../../../lib/finance/categories";
import { useLinkParam } from "../../../components/useLinkParam";
import { getClient } from "../../../lib/amplify";
import { TransactionBulkModal } from "../../../components/finance/TransactionBulkModal";
import { TransactionAddModal } from "../../../components/finance/TransactionAddModal";
import { NO_SPEND_GROUP } from "../../../../lib/finance/tx-filter";
import { notePreview } from "../../../../lib/note-search";
import { useHideAmounts } from "../../../components/finance/hide-amounts";

type Result = OpResultOf<"list_finance_transactions">;

const LIMIT = 500; // 90 days by default: room for a busy quarter (the op's max)

export default function FinanceTransactions() {
  useHideAmounts(); // redraw when the eye hides / shows amounts
  const params = useLocalSearchParams<{ uncategorized?: string; categories?: string; accountId?: string; month?: string; title?: string; ledger?: string; from?: string; to?: string; exact?: string; except?: string; schedule?: string }>();
  // From a budget row: only its exact category, or without the sub-categories other lines own.
  const [exactCats, setExactCats] = useState(params.exact === "1");
  const [exceptCats, setExceptCats] = useState<string[]>(() => (params.except ? params.except.split(",").filter(Boolean) : []));
  const accounts = useFinanceAccounts();
  const [month, setMonth] = useState(() => (params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : todayIso().slice(0, 7)));
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const { people } = usePeople();
  const [filters, setFilters] = useState<TxFilters>(() => ({
    ...NO_FILTERS,
    accountIds: params.accountId ? [params.accountId] : [],
    categories: params.categories ? params.categories.split(",").filter(Boolean) : [],
    uncategorized: params.uncategorized === "1",
    ...(params.ledger ? { ledger: params.ledger } : {}),
    // Dates from a link; else the last 90 days, unless a link asks for a month.
    ...(params.from && params.to && /^\d{4}-\d{2}-\d{2}$/.test(params.from) && /^\d{4}-\d{2}-\d{2}$/.test(params.to)
      ? { custom: { from: params.from, to: params.to } }
      : params.month
        ? {}
        : { custom: { from: addDays(todayIso(), -90), to: todayIso() } }),
  }));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<FinanceTx | null>(null);
  const [groups] = useSpendGroups();
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  // Select mode: taps pick rows; "Edit N" opens the bulk editor.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkIds, setBulkIds] = useState<string[] | null>(null);
  const toggleSelected = (id: string) =>
    setSelected((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const endSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  // Picks follow the list: a row filtered away is no longer picked.
  useEffect(() => {
    if (!data) return;
    setSelected((cur) => {
      const shown = new Set(data.transactions.map((t) => t.id));
      const next = new Set([...cur].filter((id) => shown.has(id)));
      return next.size === cur.size ? cur : next;
    });
  }, [data]);

  // ?schedule=… : only the payments linked to that scheduled transaction, all dates.
  const [schedule, setSchedule] = useState<string | null>(params.schedule || null);
  const [scheduleName, setScheduleName] = useState<string | null>(null);
  useEffect(() => {
    if (params.schedule) setSchedule(params.schedule);
  }, [params.schedule]);
  useEffect(() => {
    if (!schedule) return setScheduleName(null);
    let live = true;
    void getClient()
      .models.homeFinanceRecurring.get({ id: schedule })
      .then((r) => live && setScheduleName(r.data?.description ?? "a deleted schedule"))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [schedule]);

  // Opened from a link (?tx=…, lib/deep-link.ts): show that transaction's
  // month, unfiltered, and open it once the list is in.
  const [pendingTx, setPendingTx] = useState<{ id: string; month: string } | null>(null);
  useLinkParam("tx", true, (id) => {
    void (async () => {
      const { data: row } = await getClient().models.homeFinanceTransaction.get({ id }).catch(() => ({ data: null }));
      if (!row?.date) return Alert.alert("That transaction isn't here", "It may have been deleted.");
      setFilters({ ...NO_FILTERS });
      setSchedule(null);
      setTyped("");
      setQuery("");
      setMonth(row.date.slice(0, 7));
      setPendingTx({ id, month: row.date.slice(0, 7) });
    })();
  });
  useEffect(() => {
    if (!pendingTx || !data || loading) return;
    const tx = data.transactions.find((t) => t.id === pendingTx.id);
    if (tx) {
      setEditing(tx);
      setPendingTx(null);
    } else if (month === pendingTx.month) setPendingTx(null);
  }, [pendingTx, data, loading, month]);
  const groupName = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);

  // Search as you type, a beat after the last keystroke.
  useEffect(() => {
    const t = setTimeout(() => setQuery(typed.trim()), 350);
    return () => clearTimeout(t);
  }, [typed]);

  const monthWindow = useMemo(() => monthRange(`${month}-01`), [month]);
  const range = useMemo(() => {
    const c = filters.custom;
    if (!c) return monthWindow;
    const [fromIso, toIso] = c.from <= c.to ? [c.from, c.to] : [c.to, c.from];
    const f = (iso: string) => fmtDate(iso, { month: "short", day: "numeric", year: "numeric" });
    return { fromIso, toIso, label: `${f(fromIso)} – ${f(toIso)}` };
  }, [monthWindow, filters.custom]);

  const load = useCallback(async () => {
    const r = await callOp("list_finance_transactions", {
      // A schedule's payments span all dates (the op's default with recurringId), unless custom dates are on.
      ...(schedule ? { recurringId: schedule, ...(filters.custom ? { from: range.fromIso, to: range.toIso } : {}) } : { from: range.fromIso, to: range.toIso }),
      limit: LIMIT,
      sort: filters.sort,
      ...(query ? { query } : {}),
      ...(filters.accountIds.length ? { accountIds: filters.accountIds } : {}),
      ...(filters.categories.length ? { categories: filters.categories } : {}),
      ...(filters.personIds.length ? { personIds: filters.personIds } : {}),
      ...(filters.uncategorized ? { uncategorized: true } : {}),
      ...(filters.direction ? { direction: filters.direction } : {}),
      ...(filters.ledger ? { ledger: filters.ledger } : {}),
      ...(filters.spendGroupId ? { spendGroupId: filters.spendGroupId } : {}),
      ...(filters.categories.length && exactCats ? { exactCategories: true } : {}),
      ...(filters.categories.length && exceptCats.length ? { exceptCategories: exceptCats } : {}),
    });
    setLoading(false);
    if ("error" in r) return setError(r.error);
    setError(null);
    setData(r.result);
  }, [range, query, filters, exactCats, exceptCats, schedule]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  async function onRefresh() {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  const thisMonth = todayIso().slice(0, 7);
  const shownAccounts = accounts.filter((a) => a.active || filters.accountIds.includes(a.id));
  const owners = useMemo(() => ledgerPeople(people as any[]), [people]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const ledgers = useMemo(() => [{ key: "household", name: "Household" }, ...owners.map((p) => ({ key: p.id, name: p.name }))], [owners]);
  const nameOf = (list: Array<{ id: string; name: string }>, id: string) => list.find((x) => x.id === id)?.name ?? "?";
  const count = activeFilterCount(filters);
  // What's on, each removable.
  const onChips: Array<{ key: string; label: string; remove: () => void; color?: string }> = [
    ...(schedule ? [{ key: "schedule", label: `Paid “${scheduleName ?? "…"}” · all dates`, remove: () => setSchedule(null) }] : []),
    ...(exactCats && filters.categories.length ? [{ key: "exact", label: "Only that exact category", remove: () => setExactCats(false) }] : []),
    ...(exceptCats.length && filters.categories.length ? [{ key: "except", label: `Not in other lines (${exceptCats.length})`, remove: () => setExceptCats([]) }] : []),
    ...(filters.uncategorized ? [{ key: "uncat", label: "Needs category", color: WARN, remove: () => setFilters({ ...filters, uncategorized: false }) }] : []),
    ...(filters.direction ? [{ key: "dir", label: filters.direction === "in" ? "Money in" : filters.direction === "spending" ? "Spending" : "Money out", remove: () => setFilters({ ...filters, direction: "" as const }) }] : []),
    ...(filters.ledger ? [{ key: "ledger", label: `Counts in ${ledgers.find((l) => l.key === filters.ledger)?.name ?? "?"}`, remove: () => setFilters({ ...filters, ledger: "" }) }] : []),
    ...(filters.spendGroupId
      ? [{ key: "group", label: filters.spendGroupId === NO_SPEND_GROUP ? "No group" : (groupName.get(filters.spendGroupId) ?? "Group"), remove: () => setFilters({ ...filters, spendGroupId: "" }) }]
      : []),
    ...filters.accountIds.map((id) => ({ key: `a-${id}`, label: nameOf(accounts, id), remove: () => setFilters({ ...filters, accountIds: filters.accountIds.filter((x) => x !== id) }) })),
    ...filters.categories.map((c) => ({ key: `c-${c}`, label: c, remove: () => setFilters({ ...filters, categories: filters.categories.filter((x) => x !== c) }) })),
    ...filters.personIds.map((id) => ({ key: `p-${id}`, label: `from ${nameOf(people as any[], id)}`, remove: () => setFilters({ ...filters, personIds: filters.personIds.filter((x) => x !== id) }) })), // eslint-disable-line @typescript-eslint/no-explicit-any
  ];

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <FinanceHeader
        title={params.title || "Transactions"}
        right={
          selecting ? (
            <Pressable onPress={endSelecting} hitSlop={10} style={{ padding: 4 }}>
              <Text style={{ color: ACCENT, fontWeight: "600", fontSize: 15 }}>Done</Text>
            </Pressable>
          ) : (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Pressable onPress={() => setImporting(true)} hitSlop={8} style={{ padding: 4 }} accessibilityLabel="Import a CSV export">
                <Ionicons name="download-outline" size={22} color={ACCENT} />
              </Pressable>
              <Pressable onPress={() => setAdding(true)} hitSlop={8} style={{ padding: 4 }} accessibilityLabel="Add a transaction">
                <Ionicons name="add" size={24} color={ACCENT} />
              </Pressable>
              <Pressable onPress={() => setSelecting(true)} hitSlop={8} style={{ padding: 4 }}>
                <Text style={{ color: ACCENT, fontWeight: "600", fontSize: 15 }}>Select</Text>
              </Pressable>
              <Pressable onPress={() => setFiltersOpen(true)} hitSlop={10} style={{ padding: 4, flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Ionicons name={count ? "funnel" : "funnel-outline"} size={22} color={ACCENT} />
                {count > 0 && (
                  <View style={{ backgroundColor: ACCENT, borderRadius: 9, minWidth: 18, height: 18, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 }}>
                    <Text style={{ color: "#fff", fontSize: 11, fontWeight: "700" }}>{count}</Text>
                  </View>
                )}
              </Pressable>
            </View>
          )
        }
      />

      <View style={{ paddingHorizontal: 16, gap: 8, paddingBottom: 8 }}>
        {schedule && !filters.custom ? (
          <Text style={{ fontSize: 16, fontWeight: "600", color: "#333", textAlign: "center", paddingHorizontal: 4 }}>All dates</Text>
        ) : filters.custom ? (
          <View style={[fs.rowBetween, { paddingHorizontal: 4 }]}>
            <Pressable onPress={() => setFiltersOpen(true)} style={{ flex: 1 }}>
              <Text style={{ fontSize: 16, fontWeight: "600", color: "#333", textAlign: "center" }}>{range.label}</Text>
            </Pressable>
            <Pressable onPress={() => setFilters({ ...filters, custom: null })} hitSlop={10}>
              <Ionicons name="close-circle" size={20} color="#bbb" />
            </Pressable>
          </View>
        ) : (
        <View style={[fs.rowBetween, { paddingHorizontal: 4 }]}>
          <Pressable onPress={() => setMonth(shiftMonth(`${month}-01`, -1).slice(0, 7))} hitSlop={10}>
            <Ionicons name="chevron-back" size={22} color={ACCENT} />
          </Pressable>
          <Pressable onPress={() => setMonth(thisMonth)} disabled={month === thisMonth}>
            <Text style={{ fontSize: 16, fontWeight: "600", color: "#333" }}>{range.label}</Text>
          </Pressable>
          <Pressable onPress={() => setMonth(shiftMonth(`${month}-01`, 1).slice(0, 7))} disabled={month >= thisMonth} hitSlop={10} style={month >= thisMonth && { opacity: 0.3 }}>
            <Ionicons name="chevron-forward" size={22} color={ACCENT} />
          </Pressable>
        </View>
        )}
        <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: "#fff", borderRadius: 10, paddingHorizontal: 10, gap: 6 }}>
          <Ionicons name="search" size={16} color="#999" />
          <TextInput
            style={{ flex: 1, paddingVertical: 9, fontSize: 15, color: "#222" }}
            value={typed}
            onChangeText={setTyped}
            placeholder="Search description or notes"
            placeholderTextColor="#999"
            autoCorrect={false}
            clearButtonMode="while-editing"
            returnKeyType="search"
          />
        </View>
        <ScrollView horizontal style={{ flexGrow: 0, flexShrink: 0 }} showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          <Chip label={`↕ ${SORT_LABELS[filters.sort]}`} on={filters.sort !== "newest"} onPress={() => setFiltersOpen(true)} />
          {onChips.length === 0 ? (
            <>
              <Chip label="Needs category" color={WARN} onPress={() => setFilters({ ...filters, uncategorized: true })} />
              <Chip label="Filters…" onPress={() => setFiltersOpen(true)} />
            </>
          ) : (
            onChips.map((c) => <Chip key={c.key} label={`${c.label} ✕`} on color={c.color} onPress={c.remove} />)
          )}
        </ScrollView>
      </View>

      {loading && !data ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : error && !data ? (
        <Text style={fs.empty}>{error}</Text>
      ) : (
        <FlatList
          data={data?.transactions ?? []}
          keyExtractor={(t) => t.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: selecting ? 100 : 40 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          ListHeaderComponent={
            data ? (
              <View style={{ paddingVertical: 6, paddingHorizontal: 4, gap: 2 }}>
                <View style={fs.rowBetween}>
                  <Text style={fs.muted}>
                    {data.count} transaction{data.count === 1 ? "" : "s"}
                    {data.count > data.transactions.length ? ` · showing ${data.transactions.length}` : ""}
                    {loading ? " · loading…" : ""}
                  </Text>
                  {selecting && data.transactions.length > 0 && (
                    <Pressable
                      onPress={() => setSelected(data.transactions.every((t) => selected.has(t.id)) ? new Set() : new Set(data.transactions.map((t) => t.id)))}
                      hitSlop={8}
                    >
                      <Text style={{ color: ACCENT, fontWeight: "600" }}>{data.transactions.every((t) => selected.has(t.id)) ? "Select none" : "Select all"}</Text>
                    </Pressable>
                  )}
                </View>
                {/* Every match, posted only (txTotals, like the web). */}
                <View style={{ flexDirection: "row", gap: 14 }}>
                  <Text style={fs.muted}>
                    In <Money value={data.inflow} sign style={{ fontSize: 12 }} />
                  </Text>
                  <Text style={fs.muted}>
                    Out <Money value={data.outflow} style={{ fontSize: 12 }} />
                  </Text>
                  <Text style={[fs.muted, { fontWeight: "600" }]}>
                    Net <Money value={data.inflow + data.outflow} sign style={{ fontSize: 12, fontWeight: "600" }} />
                  </Text>
                </View>
              </View>
            ) : null
          }
          ListEmptyComponent={<Text style={fs.empty}>No transactions match.</Text>}
          renderItem={({ item }) => (
            <TxRow
              tx={item}
              group={item.spendGroupId ? groupName.get(item.spendGroupId) : undefined}
              picked={selecting ? selected.has(item.id) : undefined}
              onPress={() => (selecting ? toggleSelected(item.id) : setEditing(item))}
              onLongPress={selecting ? undefined : () => {
                setSelecting(true);
                setSelected(new Set([item.id]));
              }}
            />
          )}
        />
      )}

      {selecting && (
        <View style={{ position: "absolute", left: 16, right: 16, bottom: 24, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#fff", borderRadius: 14, padding: 10, shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 10, shadowOffset: { width: 0, height: 2 }, elevation: 4 }}>
          <Text style={[fs.muted, { flex: 1, paddingLeft: 6 }]}>{selected.size ? `${selected.size} selected` : "Tap rows to select"}</Text>
          <Pressable
            onPress={() => setBulkIds([...selected])}
            disabled={!selected.size}
            style={({ pressed }) => [{ backgroundColor: ACCENT, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10 }, !selected.size && { opacity: 0.4 }, pressed && fs.pressed]}
          >
            <Text style={{ color: "#fff", fontWeight: "600" }}>Edit {selected.size || ""}</Text>
          </Pressable>
        </View>
      )}

      <TransactionFiltersSheet
        visible={filtersOpen}
        value={filters}
        accounts={shownAccounts}
        people={financePeople(people, filters.personIds).map((p) => ({ id: p.id, name: p.name }))}
        ledgers={owners.length ? ledgers : []}
        groups={groups}
        defaultRange={{ from: monthWindow.fromIso, to: monthWindow.toIso > todayIso() ? todayIso() : monthWindow.toIso }}
        onClose={() => setFiltersOpen(false)}
        onApply={(f) => {
          setFiltersOpen(false);
          setFilters(f);
        }}
      />
      <TransactionEditModal
        tx={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void load();
        }}
      />
      <TransactionBulkModal
        ids={bulkIds}
        onClose={() => setBulkIds(null)}
        onSaved={(saved) => {
          setBulkIds(null);
          if (saved.length) endSelecting();
          void load();
        }}
      />
      <ImportCsvSheet visible={importing} accountId={params.accountId || null} onClose={() => setImporting(false)} onImported={() => void load()} />
      <TransactionAddModal
        visible={adding}
        onClose={() => setAdding(false)}
        onSaved={() => {
          setAdding(false);
          void load();
        }}
      />
    </SafeAreaView>
  );
}

/** `picked` is set in select mode: a check circle shows whether the row is picked. */
function TxRow({ tx, group, picked, onPress, onLongPress }: { tx: FinanceTx; group?: string; picked?: boolean; onPress: () => void; onLongPress?: () => void }) {
  const uncat = tx.category === UNCATEGORIZED;
  const meta = [
    fmtDate(tx.date),
    tx.items?.length ? `Itemized · ${new Set(tx.items.map((i) => i.category)).size} categories` : tx.category,
    tx.categorySource === "LLM" ? "guessed" : null,
    tx.person && (tx.amount ?? 0) > 0 ? `from ${tx.person}` : null,
    // Whose budget, when not the household's (an itemized charge may split).
    tx.items?.some((i) => i.ledger && i.ledger !== tx.ledger) ? "split budget" : tx.ledger !== "household" ? `${tx.ledgerName}'s` : null,
    tx.spendGroupId ? (group ?? "group") : null,
    tx.status === "PENDING" ? "pending" : null,
  ].filter(Boolean);
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "#fff", borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, marginVertical: 3 }, pressed && fs.pressed]}>
      {picked !== undefined && <Ionicons name={picked ? "checkmark-circle" : "ellipse-outline"} size={22} color={picked ? ACCENT : "#bbb"} />}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={fs.text} numberOfLines={1}>
          {tx.description || "(no description)"}
        </Text>
        <Text style={[fs.muted, uncat && { color: WARN }]} numberOfLines={1}>
          {meta.join(" · ")}
        </Text>
        {tx.notes ? (
          <Text style={[fs.muted, { fontStyle: "italic" }]} numberOfLines={1}>
            {notePreview(tx.notes)}
          </Text>
        ) : null}
      </View>
      <Money value={tx.amount} sign style={{ fontSize: 15 }} />
    </Pressable>
  );
}
