// Settings → Home Assistant on the phone, the twin of components/ha-health.tsx:
// can Home Hub reach HA (camera pictures, device states and controls go
// through it), checked live by /api/ha/status, and is HA still reporting
// camera events (the recent events, list_camera_events)? "Redo failed
// pictures" takes them again from Protect's recording (/api/ha/redo-picture).
// Verdict: lib/ha-health.ts.

import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { callOp } from "../lib/ops";
import { getWebJson, postWebJson } from "../lib/web-api";
import { ACCENT, DANGER, GOOD, WARN, fs } from "./finance/ui";
import { type CameraEventLite, type HaStatus, cameraSignal, haVerdict, unreachedEvent } from "../../lib/ha-health";
import { sinceLabel, withTimeout } from "../../lib/whatsapp-health";

const LEVEL = { ok: { color: GOOD, label: "Healthy" }, warn: { color: WARN, label: "Check" }, down: { color: DANGER, label: "Down" } } as const;

type Ev = CameraEventLite & { id: string };

export function HaHealthCard() {
  const [status, setStatus] = useState<HaStatus | null>(null);
  const [events, setEvents] = useState<Ev[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [redo, setRedo] = useState<{ done: number; total: number } | null>(null);

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    const late: string[] = [];
    const [s, ev] = await Promise.all([
      withTimeout(
        getWebJson<HaStatus>("/api/ha/status").catch((e) => ({ configured: true, api: { ok: false, error: e instanceof Error ? e.message : String(e) } }) as HaStatus),
        15_000,
        { configured: true, api: { ok: false, error: "No answer in time" } } as HaStatus,
        "the status check",
        late,
      ),
      withTimeout(
        callOp("list_camera_events", { days: 7 })
          .then((r) => ("error" in r ? null : (r.result.events as Ev[])))
          .catch(() => null),
        15_000,
        null,
        "camera events",
        late,
      ),
    ]);
    if (seq !== loadSeq.current) return;
    setStatus(s);
    setEvents(ev);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const verdict = status ? haVerdict(status, events) : null;
  useEffect(() => {
    if (!verdict || verdict.level !== "down") return;
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [verdict?.level, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const cams = events ? cameraSignal(events) : null;
  const failed = (events ?? []).filter((e) => unreachedEvent(e));

  async function redoPictures() {
    setRedo({ done: 0, total: failed.length });
    let fixed = 0;
    for (const [i, e] of failed.entries()) {
      try {
        const r = await postWebJson<{ picture?: boolean }>("/api/ha/redo-picture", { eventId: e.id });
        if (r?.picture) fixed++;
      } catch {
        /* counted as not redone */
      }
      setRedo({ done: i + 1, total: failed.length });
    }
    setRedo(null);
    Alert.alert(`${fixed} of ${failed.length} pictures redone`, fixed < failed.length ? "The rest still couldn't be fetched (or Protect no longer has the clip)." : "");
    void load();
  }

  const api = status?.api;
  return (
    <View style={fs.card}>
      <View style={fs.rowBetween}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Ionicons name="home-outline" size={18} color={ACCENT} />
          <Text style={fs.cardTitle}>Home Assistant</Text>
          {verdict && (
            <View style={[fs.pill, { backgroundColor: `${LEVEL[verdict.level].color}1a` }]}>
              <Text style={[fs.pillText, { color: LEVEL[verdict.level].color }]}>{LEVEL[verdict.level].label}</Text>
            </View>
          )}
        </View>
        <Pressable onPress={() => void load()} hitSlop={10} disabled={loading} accessibilityLabel="Check again">
          {loading ? <ActivityIndicator size="small" /> : <Ionicons name="refresh" size={18} color={ACCENT} />}
        </Pressable>
      </View>

      {!status ? (
        <Text style={fs.muted}>Checking…</Text>
      ) : (
        <>
          {verdict && (
            <View>
              <Text style={[fs.text, { fontWeight: "600" }]}>{verdict.title}</Text>
              <Text style={fs.muted}>{verdict.detail}</Text>
            </View>
          )}
          <View style={{ gap: 2 }}>
            <Row label="Address" value={status.host ?? "—"} />
            <Row label="Home Hub → HA" value={api?.ok ? `answers${api.ms != null ? ` in ${(api.ms / 1000).toFixed(1)} s` : ""}${api.version ? ` · ${api.version}` : ""}` : (api?.error ?? "—")} />
            <Row label="UniFi Protect" value={status.protect ? (status.protect.ok ? "loaded" : (status.protect.state ?? "not loaded")) : "—"} />
            <Row label="Last camera event" value={events ? sinceLabel(cams?.lastEventAt) : "—"} />
            <Row label="Last picture" value={events ? sinceLabel(cams?.lastPictureAt) : "—"} />
          </View>
          {!!status.errors?.length && <Text style={fs.muted}>{status.errors.join(" · ")}</Text>}
          {failed.length > 0 && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Pressable
                onPress={() => void redoPictures()}
                disabled={!api?.ok || !!redo}
                style={({ pressed }) => [styles.btn, { borderColor: ACCENT }, (pressed || !api?.ok || !!redo) && fs.pressed]}
              >
                {redo ? <ActivityIndicator size="small" color={ACCENT} /> : <Ionicons name="camera-outline" size={16} color={ACCENT} />}
                <Text style={{ color: ACCENT, fontWeight: "600", fontSize: 13 }}>
                  {redo ? `Redoing ${redo.done}/${redo.total}…` : `Redo ${failed.length} failed picture${failed.length === 1 ? "" : "s"}`}
                </Text>
              </Pressable>
              {!api?.ok && <Text style={fs.muted}>Once Home Assistant answers again.</Text>}
            </View>
          )}
        </>
      )}
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 8 }}>
      <Text style={[fs.muted, { width: 124 }]}>{label}</Text>
      <Text style={[fs.text, { flex: 1, fontSize: 13 }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  btn: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7 },
});
