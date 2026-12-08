// Finance overview — the phone's /finance, for the household, one person or
// everything (ledger chips): account balances in one sideways row per type
// with the type's total, scheduled money in the next 14 days with the
// projected low, this month's budget, goals; the finance screens by group on top. One
// read, get_finance_summary (lib/ops/finance.ts), the same Janet uses.

import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { callOp } from "../../../lib/ops";
import { ACCENT, BudgetBar, Chip, openFinance, Card, FinanceHeader, HeaderButton, Money, WARN, ago, fs, useFinanceSync, type OpResultOf } from "../../../components/finance/ui";
import { fmtCurrency, fmtDate } from "../../../../lib/finance/dates";
import { groupAccountsByType } from "../../../../lib/finance/accounts";
import { CASH_FLOW_SCOPES, CASH_FLOW_SCOPE_LABELS, type CashFlowScope } from "../../../../lib/finance/ledger";
import { useHideAmounts } from "../../../components/finance/hide-amounts";

type Summary = OpResultOf<"get_finance_summary">;

// The finance screens in the same groups as the web's sidebar
// (config/finance-nav.ts: Overview is this screen, then Spending, Planning,
// Net worth, Income & tax, Setup), with the web's names. Each group is a row
// with a chevron that opens its screens; which ones are open is kept on the
// phone. Categories is phone-only (the web manages them from Transactions).
const GROUPS = [
  {
    key: "spending",
    name: "Spending",
    icon: "swap-horizontal-outline",
    items: [
      { label: "Review", icon: "checkmark-done-outline", route: "review" },
      { label: "Transactions", icon: "list-outline", route: "transactions" },
      { label: "Groups", icon: "albums-outline", route: "groups" },
    ],
  },
  {
    key: "planning",
    name: "Planning",
    icon: "water-outline",
    items: [
      { label: "Budget", icon: "pie-chart-outline", route: "budget" },
      { label: "Cash flow", icon: "water-outline", route: "cash-flow" },
      { label: "Scheduled", icon: "calendar-outline", route: "scheduled" },
      { label: "Goals", icon: "flag-outline", route: "goals" },
    ],
  },
  {
    key: "worth",
    name: "Net worth",
    icon: "trending-up-outline",
    items: [
      { label: "Net worth", icon: "trending-up-outline", route: "net-worth" },
      { label: "Investment changes", icon: "swap-vertical-outline", route: "investment-changes" },
    ],
  },
  {
    key: "income",
    name: "Income & tax",
    icon: "cash-outline",
    items: [
      { label: "Tax outlook", icon: "calculator-outline", route: "tax-outlook" },
      { label: "Paychecks", icon: "cash-outline", route: "paychecks" },
    ],
  },
  {
    key: "setup",
    name: "Setup",
    icon: "options-outline",
    items: [
      { label: "Accounts", icon: "wallet-outline", route: "accounts" },
      { label: "Rules", icon: "git-branch-outline", route: "rules" },
      { label: "Categories", icon: "pricetags-outline", route: "categories" },
    ],
  },
] as const;

const OPEN_GROUPS_KEY = "finance.menu.open";

/** The finance screens by group: a row per group with a chevron, its screens under it when open. */
function FinanceMenu() {
  const [open, setOpen] = useState<string[]>([]);
  useEffect(() => {
    AsyncStorage.getItem(OPEN_GROUPS_KEY)
      .then((v) => {
        const keys = v ? JSON.parse(v) : null;
        if (Array.isArray(keys)) setOpen(keys.filter((k): k is string => typeof k === "string"));
      })
      .catch(() => {});
  }, []);
  const toggle = (key: string) =>
    setOpen((cur) => {
      const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key];
      AsyncStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });

  return (
    <View style={[fs.card, { paddingVertical: 2, gap: 0 }]}>
      {GROUPS.map((group, gi) => {
        const isOpen = open.includes(group.key);
        return (
          <View key={group.key} style={{ borderTopWidth: gi ? 1 : 0, borderTopColor: "#eee" }}>
            <Pressable
              onPress={() => toggle(group.key)}
              accessibilityRole="button"
              accessibilityState={{ expanded: isOpen }}
              style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 13 }, pressed && fs.pressed]}
            >
              <Ionicons name={group.icon} size={20} color={ACCENT} />
              <Text style={[fs.textFlex, { fontSize: 16, fontWeight: "600" }]}>{group.name}</Text>
              {!isOpen && <Text style={fs.muted}>{group.items.length}</Text>}
              <Ionicons name={isOpen ? "chevron-down" : "chevron-forward"} size={18} color="#999" />
            </Pressable>
            {isOpen &&
              group.items.map((sec) => (
                <Pressable
                  key={sec.route}
                  onPress={() => openFinance(sec.route)}
                  style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, paddingLeft: 32, borderTopWidth: 1, borderTopColor: "#f4f4f4" }, pressed && fs.pressed]}
                >
                  <Ionicons name={sec.icon} size={18} color="#888" />
                  <Text style={[fs.textFlex, { fontSize: 15 }]}>{sec.label}</Text>
                  <Ionicons name="chevron-forward" size={16} color="#ccc" />
                </Pressable>
              ))}
          </View>
        );
      })}
    </View>
  );
}

export default function FinanceOverview() {
  useHideAmounts(); // redraw when the eye hides / shows amounts
  const [s, setS] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Whose money: household, a person's own, or all (lib/finance/ledger.ts).
  const [ledger, setLedger] = useState("household");
  // Which accounts the cash flow counts: checking (default) or checking + savings.
  const [cashFlow, setCashFlow] = useState<CashFlowScope>("checking");

  const load = useCallback(async () => {
    const r = await callOp("get_finance_summary", { ledger, cashFlow });
    if ("error" in r) setError(r.error);
    else {
      setError(null);
      setS(r.result);
    }
  }, [ledger, cashFlow]);
  const { syncing, sync } = useFinanceSync(() => void load());

  useEffect(() => {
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

  const header = <FinanceHeader title="Finance" back={false} right={<HeaderButton icon="sync-outline" onPress={() => void sync()} busy={syncing} />} />;

  if (!s) {
    return (
      <SafeAreaView style={fs.screen} edges={["top"]}>
        {header}
        <ScrollView contentContainerStyle={fs.body}>
          <FinanceMenu />
          <View style={{ paddingTop: 24, alignItems: "center" }}>{error ? <Text style={fs.empty}>{error}</Text> : <ActivityIndicator />}</View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const b = s.budget;
  const over = b.lines.filter((l) => l.budgeted > 0 && l.spent > l.budgeted).sort((x, y) => y.spent - y.budgeted - (x.spent - x.budgeted));
  const hasBudget = s.contributions.length > 0 || b.lines.length > 0;
  const cash = s.accounts.filter((a) => !a.invested);
  const groups = groupAccountsByType(s.accounts.map((a) => ({ ...a, currentBalance: a.balance })));

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      {header}
      <Text style={[fs.muted, { paddingHorizontal: 20, paddingBottom: 8 }]}>
        {s.lastSync ? `Last sync ${ago(s.lastSync.at)} · ${s.lastSync.status ?? "?"}${s.lastSync.txInserted ? ` · ${s.lastSync.txInserted} new` : ""}` : "Never synced"}
      </Text>
      <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
        <FinanceMenu />

        {s.ledgers.length > 2 && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {s.ledgers.map((l) => (
              <Chip key={l.key} label={l.key === "all" ? "Everything" : l.name} on={ledger === l.key} onPress={() => setLedger(l.key)} />
            ))}
          </View>
        )}

        {s.accounts.length === 0 ? (
          <Card>
            <Text style={fs.text}>
              {s.ledger === "household" ? "No accounts yet. Add the joint account on the web (Finance → Accounts) and link it to SimpleFIN." : `No accounts for ${s.ledgerName}.`}
            </Text>
          </Card>
        ) : (
          groups.map((g) => (
            <View key={g.type} style={{ gap: 6 }}>
              <View style={[fs.rowBetween, { paddingHorizontal: 4 }]}>
                <Text style={fs.label}>{g.label}</Text>
                <Money value={g.total} cents={false} style={{ fontSize: 14, fontWeight: "600" }} />
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingRight: 4 }}>
                {g.accounts.map((a) => {
                  const belowNow = a.minBalance != null && a.balance < a.minBalance;
                  const dips = !belowNow && a.lowPoint && a.minBalance != null && a.lowPoint.balance < a.minBalance;
                  const owner = s.ledger === "all" && a.ledger !== "household" ? s.ledgers.find((l) => l.key === a.ledger)?.name : null;
                  return (
                    <Pressable
                      key={a.id}
                      onPress={() => openFinance("transactions", { accountId: a.id, title: a.name })}
                      style={({ pressed }) => [fs.card, { width: 160, gap: 2, paddingVertical: 12 }, pressed && fs.pressed]}
                    >
                      <Text style={fs.text} numberOfLines={1}>
                        {a.name}
                      </Text>
                      <Money value={a.balance} cents={false} style={{ fontSize: 18, fontWeight: "600" }} />
                      <Text style={fs.muted} numberOfLines={1}>
                        {owner ? `${owner} · ` : ""}
                        {ago(a.updatedAt)}
                      </Text>
                      {(belowNow || dips) && (
                        <Text style={[fs.muted, { color: WARN }]} numberOfLines={1}>
                          ⚠︎ {belowNow ? `Under ${fmtCurrency(a.minBalance, { cents: false })}` : `${fmtCurrency(a.lowPoint!.balance, { cents: false })} on ${fmtDate(a.lowPoint!.date)}`}
                        </Text>
                      )}
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ))
        )}

        {/* Cash flow: today's cash, then each scheduled payment with the balance after it (lib/finance/cash-forecast.ts). */}
        {s.forecast ? (
          <Card title="Cash flow · next 30 days" link="Plan" onLink={() => openFinance("cash-flow")}>
            <View style={{ flexDirection: "row", gap: 6 }}>
              {CASH_FLOW_SCOPES.map((k) => (
                <Chip key={k} label={CASH_FLOW_SCOPE_LABELS[k]} on={cashFlow === k} onPress={() => setCashFlow(k)} />
              ))}
            </View>
            <View style={fs.rowBetween}>
              <View>
                <Text style={fs.muted}>{CASH_FLOW_SCOPE_LABELS[cashFlow]} today</Text>
                <Money value={s.forecast.start} />
              </View>
              <View style={{ alignItems: "center" }}>
                <Text style={fs.muted}>Lowest</Text>
                {s.forecast.lowest ? (
                  <Text style={[fs.text, s.forecast.rows.some((r) => r.totalLow) && { color: WARN, fontWeight: "600" }]}>
                    {fmtCurrency(s.forecast.lowest.balance, { cents: false })} <Text style={fs.muted}>{fmtDate(s.forecast.lowest.date)}</Text>
                  </Text>
                ) : (
                  <Text style={fs.muted}>—</Text>
                )}
              </View>
              <View style={{ alignItems: "flex-end" }}>
                <Text style={fs.muted}>In 30 days</Text>
                <Money value={s.forecast.end} />
              </View>
            </View>
            {(() => {
              const d = s.forecast.rows.find((r) => r.low);
              if (!d) return null;
              return (
                <Text style={[fs.muted, { color: WARN }]}>
                  {d.lowAccount
                    ? `${d.lowAccount.name} drops to ${fmtCurrency(d.lowAccount.balance, { cents: false })} on ${fmtDate(d.date)} (${d.description}), below its ${fmtCurrency(d.lowAccount.min, { cents: false })} minimum`
                    : `${CASH_FLOW_SCOPE_LABELS[cashFlow]} drops to ${fmtCurrency(d.balance, { cents: false })} on ${fmtDate(d.date)} (${d.description}), below ${s.forecast.buffer > 0 ? `the ${fmtCurrency(s.forecast.buffer, { cents: false })} buffer` : "zero"}`}
                </Text>
              );
            })()}
            {s.forecast.rows.length === 0 ? (
              <Text style={fs.muted}>Nothing scheduled in the next 30 days.</Text>
            ) : (
              s.forecast.rows.map((r, i) => (
                <View key={`${r.recurringId}-${r.date}-${i}`} style={fs.rowBetween}>
                  <Text style={[fs.muted, { width: 48 }, r.overdue && { color: WARN }]}>{r.overdue ? "Due" : fmtDate(r.date)}</Text>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={fs.text} numberOfLines={1}>
                      {r.description}
                    </Text>
                    {r.lowAccount && (
                      <Text style={[fs.muted, { color: WARN }]} numberOfLines={1}>
                        {r.lowAccount.name} → {fmtCurrency(r.lowAccount.balance, { cents: false })} (min {fmtCurrency(r.lowAccount.min, { cents: false })})
                      </Text>
                    )}
                    <Text style={fs.muted} numberOfLines={1}>
                      {r.toAccount ? `${r.account} → ${r.toAccount} · ${fmtCurrency(Math.abs(r.scheduled))}` : `${r.amount > 0 ? "+" : ""}${fmtCurrency(r.amount)}${cash.length > 1 ? ` · ${r.account}` : ""}`}
                    </Text>
                  </View>
                  <Text style={[fs.text, { fontWeight: "600" }, r.totalLow && { color: WARN }]}>{fmtCurrency(r.balance, { cents: false })}</Text>
                </View>
              ))
            )}
          </Card>
        ) : (
          <Card title="Next 14 days" link="Scheduled" onLink={() => openFinance("scheduled")}>
            {s.upcoming.length === 0 ? (
              <Text style={fs.muted}>Nothing scheduled in the next two weeks.</Text>
            ) : (
              s.upcoming.map((e, i) => (
                <View key={`${e.date}-${i}`} style={fs.rowBetween}>
                  <Text style={[fs.muted, { width: 52 }]}>{fmtDate(e.date)}</Text>
                  <Text style={fs.textFlex} numberOfLines={1}>
                    {e.description}
                  </Text>
                  <Money value={e.amount} sign />
                </View>
              ))
            )}
          </Card>
        )}

        <Card title={`Budget · ${s.month}`} link="Budget" onLink={() => openFinance("budget")}>
          {hasBudget ? (
            <>
              <Text style={fs.label}>{s.ledger === "household" ? "Contributions" : "Income"}</Text>
              {s.contributions.length === 0 && <Text style={fs.muted}>{s.ledger === "household" ? "No contribution lines in the budget." : "No income lines in the budget."}</Text>}
              {s.contributions.map((c, i) => (
                <View key={`${c.name}-${i}`} style={{ gap: 4 }}>
                  <View style={fs.rowBetween}>
                    <Text style={fs.textFlex} numberOfLines={1}>
                      {c.person ?? c.name}
                      {c.period !== "MONTHLY" ? <Text style={fs.muted}> · {c.period.toLowerCase()}</Text> : null}
                    </Text>
                    <Text style={fs.money}>
                      {fmtCurrency(c.received)} <Text style={fs.muted}>of</Text> {fmtCurrency(c.planned, { cents: false })}
                    </Text>
                  </View>
                  <BudgetBar spent={Math.max(0, c.received)} budgeted={c.planned} income />
                </View>
              ))}
              <Text style={fs.muted}>
                Received {fmtCurrency(b.received)} of {fmtCurrency(b.planned, { cents: false })} planned
              </Text>

              <View style={[fs.rowBetween, { marginTop: 6 }]}>
                <Text style={fs.label}>Spending</Text>
                <Text style={fs.money}>
                  {fmtCurrency(b.spentBudgeted)} <Text style={fs.muted}>of</Text> {fmtCurrency(b.allocated, { cents: false })}
                </Text>
              </View>
              <BudgetBar spent={b.spentBudgeted} budgeted={b.allocated} elapsed={b.elapsed} />
              <Text style={fs.muted}>All money out this month: {fmtCurrency(b.spentTotal)}</Text>

              {over.length > 0 && (
                <>
                  <Text style={[fs.label, { marginTop: 6 }]}>Over budget</Text>
                  {over.slice(0, 4).map((l) => (
                    <View key={l.seriesId} style={fs.rowBetween}>
                      <Text style={fs.textFlex}>{l.name}</Text>
                      <Text style={[fs.money, fs.danger]}>+{fmtCurrency(l.spent - l.budgeted)}</Text>
                    </View>
                  ))}
                </>
              )}
            </>
          ) : (
            <Text style={fs.muted}>No budget yet. Set one up on the web (Finance → Budget).</Text>
          )}
          {s.uncategorizedCount > 0 && (
            <Pressable onPress={() => openFinance("transactions", { uncategorized: "1", ...(s.ledger !== "all" ? { ledger: s.ledger } : {}) })} style={({ pressed }) => pressed && fs.pressed}>
              <Text style={[fs.text, { color: WARN, marginTop: 4 }]}>
                {s.uncategorizedCount} transaction{s.uncategorizedCount === 1 ? "" : "s"} need a category ›
              </Text>
            </Pressable>
          )}
        </Card>

        {s.goals.length > 0 && (
          <Card title="Goals" link="Goals" onLink={() => openFinance("goals")}>
            {s.goals.map((g) => (
              <View key={g.id} style={{ gap: 4 }}>
                <View style={fs.rowBetween}>
                  <Text style={fs.textFlex} numberOfLines={1}>
                    {g.name}
                  </Text>
                  <Text style={fs.muted}>{Math.round(g.pct * 100)}%</Text>
                </View>
                <BudgetBar spent={g.current} budgeted={g.target} income />
                <Text style={fs.muted}>
                  {fmtCurrency(g.current, { cents: false })} of {fmtCurrency(g.target, { cents: false })}
                  {g.targetDate ? ` · by ${fmtDate(g.targetDate, { month: "short", year: "numeric" })}` : ""}
                  {g.monthlyNeeded != null ? ` · ${fmtCurrency(g.monthlyNeeded, { cents: false })}/mo` : ""}
                </Text>
              </View>
            ))}
          </Card>
        )}

      </ScrollView>
    </SafeAreaView>
  );
}
