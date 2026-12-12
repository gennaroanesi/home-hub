// Messages to Janet, the phone twin of /admin/janet-messages (opened from
// Settings → WhatsApp → Message log): every WhatsApp message Janet got and
// what happened to it (lib/janet-log.ts via list_janet_messages), with
// "Run again" for the ones she never answered. Filter and period live in
// the route params (?show ?days), as on the web.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";

import { callOp } from "../../../lib/ops";
import { ScreenHeader } from "../../../components/ScreenHeader";
import { ACCENT, Chip, DANGER, GOOD, WARN, fs, type OpResultOf } from "../../../components/finance/ui";
import { STATE_TONE, type MessageState } from "../../../../lib/janet-log";

type Log = OpResultOf<"list_janet_messages">;
type Msg = Log["messages"][number];

const SHOWS = [
  { key: "all", label: "All" },
  { key: "problems", label: "Problems" },
  { key: "for_janet", label: "Sent to Janet" },
  { key: "ignored", label: "Not for Janet" },
] as const;
const DAYS = [
  { key: "1", label: "Today" },
  { key: "7", label: "7 days" },
  { key: "30", label: "30 days" },
  { key: "90", label: "90 days" },
];
const TONE_COLOR = { ok: GOOD, busy: ACCENT, muted: "#8a8a8a", problem: DANGER } as const;

const seconds = (s: number | null) => (s == null ? null : s < 90 ? `${s} s` : `${Math.round(s / 60)} min`);
function when(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function JanetMessages() {
  const params = useLocalSearchParams<{ show?: string; days?: string }>();
  const show = SHOWS.some((s) => s.key === params.show) ? (params.show as (typeof SHOWS)[number]["key"]) : "all";
  const days = DAYS.some((d) => d.key === params.days) ? params.days! : "7";
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await callOp("list_janet_messages", { days: Number(days), show });
    if ("error" in r) setError(r.error);
    else {
      setError(null);
      setLog(r.result);
    }
    setLoading(false);
  }, [days, show]);

  useEffect(() => {
    void load();
  }, [load]);

  const inFlight = useMemo(() => (log?.messages ?? []).some((m) => ["QUEUED", "WORKING", "ANSWERED"].includes(m.state)), [log]);
  useEffect(() => {
    if (!inFlight) return;
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [inFlight, load]);

  async function retry(m: Msg) {
    setRetrying(m.id);
    const r = await callOp("retry_janet_message", { id: m.id });
    setRetrying(null);
    if ("error" in r) Alert.alert("Couldn't run it again", r.error);
    else Alert.alert("Sent to Janet", "She'll answer in the same chat.");
    void load();
  }

  const counts = log?.counts ?? {};
  const problems = (counts.NOT_PICKED_UP ?? 0) + (counts.STOPPED ?? 0) + (counts.FAILED ?? 0) + (counts.NOT_DELIVERED ?? 0);

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader title="Messages to Janet" />
      <ScrollView contentContainerStyle={fs.body} refreshControl={<RefreshControl refreshing={loading && !!log} onRefresh={load} />}>
        <View style={fs.chipRow}>
          {SHOWS.map((s) => (
            <Chip
              key={s.key}
              label={s.key === "problems" && problems ? `${s.label} (${problems})` : s.label}
              on={show === s.key}
              onPress={() => router.setParams({ show: s.key === "all" ? undefined : s.key } as Record<string, string>)}
            />
          ))}
        </View>
        <View style={fs.chipRow}>
          {DAYS.map((d) => (
            <Chip key={d.key} label={d.label} on={days === d.key} onPress={() => router.setParams({ days: d.key === "7" ? undefined : d.key } as Record<string, string>)} />
          ))}
        </View>
        <Text style={fs.muted}>WhatsApp messages Janet got and what happened to each. Direct messages show only to whoever sent them.</Text>
        {error && <Text style={{ color: DANGER }}>{error}</Text>}
        {!log && loading && <ActivityIndicator style={{ marginTop: 24 }} />}
        {log && log.messages.length === 0 && <Text style={fs.muted}>Nothing here for this period.</Text>}
        {log?.messages.map((m) => {
          const tone = STATE_TONE[m.state as MessageState] ?? "muted";
          const color = TONE_COLOR[tone];
          const timing = [
            m.waitSeconds != null && m.waitSeconds > 5 ? `waited ${seconds(m.waitSeconds)}` : null,
            m.turnSeconds != null ? `Janet ${seconds(m.turnSeconds)}` : null,
            m.sendSeconds != null && m.sendSeconds > 5 ? `sent after ${seconds(m.sendSeconds)}` : null,
            m.retryCount > 0 ? `run again ${m.retryCount}×` : null,
          ].filter(Boolean);
          return (
            <View key={m.id} style={[fs.card, { gap: 6 }, tone === "muted" && { opacity: 0.75 }]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <Text style={[fs.text, { fontWeight: "600", fontSize: 13 }]}>{m.from}</Text>
                <Text style={fs.muted}>· {m.where === "direct" ? "Direct" : "Family group"} · {when(m.at)}</Text>
                <View style={[fs.pill, { backgroundColor: `${color}1a`, marginLeft: "auto" }]}>
                  <Text style={[fs.pillText, { color }]}>{m.label}</Text>
                </View>
              </View>
              <Text style={fs.text}>{m.text || "(no text)"}</Text>
              {m.why && <Text style={[fs.muted, tone === "problem" && { color: DANGER }]}>{m.why}</Text>}
              {m.reply && (
                <Text style={[fs.muted, { borderLeftWidth: 2, borderLeftColor: "#ccc", paddingLeft: 8 }]} numberOfLines={3}>
                  Janet: {m.reply}
                </Text>
              )}
              {(timing.length > 0 || m.retryable) && (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  {timing.length > 0 && <Text style={[fs.muted, { flex: 1, fontSize: 12 }]}>{timing.join(" · ")}</Text>}
                  {m.retryable && (
                    <Pressable
                      onPress={() => void retry(m)}
                      disabled={retrying === m.id}
                      style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderColor: ACCENT, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, marginLeft: "auto" }, (pressed || retrying === m.id) && fs.pressed]}
                    >
                      {retrying === m.id ? <ActivityIndicator size="small" color={ACCENT} /> : <Ionicons name="refresh" size={14} color={ACCENT} />}
                      <Text style={{ color: ACCENT, fontWeight: "600", fontSize: 13 }}>{m.state === "IGNORED" ? "Send to Janet" : "Run again"}</Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          );
        })}
        {problems > 0 && show !== "problems" && <Text style={[fs.muted, { color: WARN }]}>{problems} never answered or not delivered in this period.</Text>}
      </ScrollView>
    </SafeAreaView>
  );
}
