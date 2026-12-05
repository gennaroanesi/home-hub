// Usage, the native twin of /admin/usage: page / screen opens on the web and
// the phone (homeUsageEvent, logged by lib/usage.ts), summarized by the
// get_usage_report op: views, visits, active days, views per day (tap a bar
// for its numbers), per person, and the most-used web pages and phone
// screens. Period and person live in the route params (?days ?person), as
// on the web. The web's "sidebar pages nobody opened" card needs the web
// sidebar (config/nav.ts), so it stays on the web.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp } from "../../../lib/ops";
import { ScreenHeader } from "../../../components/ScreenHeader";
import { ACCENT, Chip, fs, DANGER, type OpResultOf } from "../../../components/finance/ui";
import { USAGE_PERIODS, usageDayLabel, usageDaySeries, usageWhen } from "../../../../lib/usage";

type Report = OpResultOf<"get_usage_report">;
type ScreenRow = Report["screens"][number];

export default function Usage() {
  const params = useLocalSearchParams<{ days?: string; person?: string }>();
  const period = USAGE_PERIODS.some((p) => p.key === params.days) ? params.days! : "90";
  const person = params.person ?? "";
  const [report, setReport] = useState<Report | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const r = await callOp("get_usage_report", { days: Number(period), ...(person ? { personName: person } : {}) });
    if ("error" in r) setError(r.error);
    else {
      setReport(r.result);
      if (!person) setNames(r.result.people.map((p) => p.name));
    }
    setLoading(false);
  }, [period, person]);

  useEffect(() => {
    void load();
  }, [load]);

  const web = report?.screens.filter((s) => s.kind === "web") ?? [];
  const phone = report?.screens.filter((s) => s.kind === "phone") ?? [];

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader title="Usage" />
      <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={loading && !!report} onRefresh={load} />}>
        <View style={fs.chipRow}>
          {USAGE_PERIODS.map((p) => (
            <Chip key={p.key} label={p.label} on={period === p.key} onPress={() => router.setParams({ days: p.key === "90" ? undefined : p.key } as Record<string, string>)} />
          ))}
        </View>
        {names.length > 0 && (
          <View style={fs.chipRow}>
            <Chip label="Everyone" on={!person} onPress={() => router.setParams({ person: undefined } as unknown as Record<string, string>)} />
            {names.map((n) => (
              <Chip key={n} label={n} on={person === n} onPress={() => router.setParams({ person: n })} />
            ))}
          </View>
        )}
        <Text style={fs.muted}>Every page or screen opened on the web and the phone app. A visit is a run of use with no 30-minute break. Kept for a year.</Text>

        {!!error && <Text style={[fs.text, { color: DANGER }]}>{error}</Text>}
        {loading && !report && <ActivityIndicator style={{ marginTop: 24 }} />}

        {report && (
          <View style={{ gap: 12, opacity: loading ? 0.6 : 1 }}>
            <View style={styles.stats}>
              <Stat label="Views" value={report.views} />
              <Stat label="Visits" value={report.visits} />
              <Stat label="Active days" value={report.activeDays} hint={`of ${USAGE_PERIODS.find((p) => p.key === period)?.label.toLowerCase()}`} />
            </View>

            <View style={fs.card}>
              <Text style={fs.cardTitle}>Views per day</Text>
              <DailyChart days={report.days} from={report.from} to={report.to} />
            </View>

            <View style={fs.card}>
              <Text style={fs.cardTitle}>People</Text>
              {report.people.length === 0 ? (
                <Text style={fs.muted}>Nothing logged in this period yet.</Text>
              ) : (
                report.people.map((p, i) => (
                  <View key={p.username} style={[{ paddingVertical: 6 }, i > 0 && styles.divider]}>
                    <View style={fs.rowBetween}>
                      <Text style={[fs.text, { fontWeight: "600" }]}>{p.name}</Text>
                      <Text style={fs.money}>
                        {p.views} views · {p.visits} visits
                      </Text>
                    </View>
                    <Text style={fs.muted}>
                      Web {p.web} · iPhone {p.ios} · Android {p.android} · last {usageWhen(p.lastSeen)}
                    </Text>
                  </View>
                ))
              )}
            </View>

            <ScreenList title="Phone screens" rows={phone} />
            <ScreenList title="Web pages" rows={web} />
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <View style={[fs.card, { flex: 1, gap: 2, padding: 12 }]}>
      <Text style={fs.muted}>{label}</Text>
      <Text style={[fs.big, { fontVariant: ["tabular-nums"] }]}>{value}</Text>
      {!!hint && <Text style={[fs.muted, { fontSize: 11 }]}>{hint}</Text>}
    </View>
  );
}

/** One series, one hue; tap a day for its numbers. */
function DailyChart({ days, from, to }: { days: Report["days"]; from: string; to: string }) {
  const series = useMemo(() => usageDaySeries(days, from, to), [days, from, to]);
  const [picked, setPicked] = useState<number | null>(null);
  const max = Math.max(1, ...series.map((d) => d.views));
  const shown = picked != null ? series[picked] : null;
  const gap = series.length > 60 ? 0 : 2;
  return (
    <View>
      <Text style={[fs.muted, { minHeight: 18 }]}>
        {shown ? (
          <>
            <Text style={{ color: "#333", fontWeight: "600" }}>{usageDayLabel(shown.day)}</Text> · {shown.views} views · {shown.visits} visits · {shown.people}{" "}
            {shown.people === 1 ? "person" : "people"}
          </>
        ) : (
          "Tap a day for its numbers"
        )}
      </Text>
      <View style={[styles.chart, { gap }]}>
        {series.map((d, i) => (
          <Pressable key={d.day} style={styles.barSlot} onPress={() => setPicked(picked === i ? null : i)} hitSlop={{ top: 8, bottom: 8 }}>
            <View
              style={{
                height: d.views ? `${Math.max(2, (d.views / max) * 100)}%` : 0,
                backgroundColor: picked === i ? "#4d3f38" : ACCENT,
                borderTopLeftRadius: series.length > 60 ? 1 : 4,
                borderTopRightRadius: series.length > 60 ? 1 : 4,
              }}
            />
          </Pressable>
        ))}
      </View>
      <View style={fs.rowBetween}>
        <Text style={[fs.muted, { fontSize: 11 }]}>{usageDayLabel(series[0]?.day ?? from)}</Text>
        <Text style={[fs.muted, { fontSize: 11 }]}>{usageDayLabel(series[series.length - 1]?.day ?? to)}</Text>
      </View>
    </View>
  );
}

function ScreenList({ title, rows }: { title: string; rows: ScreenRow[] }) {
  const [all, setAll] = useState(false);
  const max = Math.max(1, ...rows.map((r) => r.views));
  const list = all ? rows : rows.slice(0, 15);
  return (
    <View style={fs.card}>
      <Text style={fs.cardTitle}>
        {title} <Text style={fs.muted}>{rows.length}</Text>
      </Text>
      {rows.length === 0 && <Text style={fs.muted}>Nothing yet.</Text>}
      {list.map((r) => (
        <View key={r.screen} style={{ gap: 3 }}>
          <View style={fs.rowBetween}>
            <Text style={[fs.textFlex, { fontWeight: "500" }]} numberOfLines={1}>
              {r.screen}
            </Text>
            <Text style={fs.money}>{r.views}</Text>
          </View>
          <View style={fs.bar}>
            <View style={[fs.barFill, { width: `${(r.views / max) * 100}%`, backgroundColor: ACCENT }]} />
          </View>
          <Text style={[fs.muted, { fontSize: 11 }]}>
            {r.people.map((p) => `${p.name} ${p.views}`).join(" · ")} · last {usageWhen(r.lastSeen)}
          </Text>
        </View>
      ))}
      {rows.length > 15 && (
        <Pressable onPress={() => setAll(!all)} hitSlop={6}>
          <Text style={fs.link}>{all ? "Show fewer" : `Show all ${rows.length}`}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stats: { flexDirection: "row", gap: 8 },
  chart: { flexDirection: "row", alignItems: "flex-end", height: 120, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#ccc", marginVertical: 4 },
  barSlot: { flex: 1, height: "100%", justifyContent: "flex-end" },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#eee" },
});
