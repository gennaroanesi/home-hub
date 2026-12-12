// Settings → WhatsApp on the phone, the twin of components/whatsapp-health.tsx:
// is Janet's WhatsApp working? The bot's ECS task comes from
// /api/whatsapp/status, its own report from the homeBotStatus row
// (heartbeat, QR, groups), the outbound queue from the message table.
// Restart / Link again go through /api/whatsapp/action; the household group
// is picked here (homeSettings.whatsappGroupJid). Verdict and the rest of
// the rules: lib/whatsapp-health.ts.
//
// The QR is drawn in a WebView (qrcode-generator from jsDelivr), so the bot's
// phone can scan it off this screen. Builds without react-native-webview
// open Settings on the web instead.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, NativeModules, Pressable, StyleSheet, Text, TurboModuleRegistry, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as WebBrowser from "expo-web-browser";
import { router } from "expo-router";

import { getClient } from "../lib/amplify";
import { getWebJson, postWebJson, webUrl } from "../lib/web-api";
import { OptionSheet } from "./wardrobe/shared";
import { ACCENT, DANGER, GOOD, WARN, fs } from "./finance/ui";
import {
  type BotGroup,
  type BotReport,
  type QueueRow,
  type WhatsappStatus,
  currentHealth,
  failedMessageLabel,
  householdGroupChoice,
  outboundByStatus,
  parseBotGroups,
  sinceLabel,
  whatsappVerdict,
  withTimeout,
} from "../../lib/whatsapp-health";

type Report = BotReport & { groups?: BotGroup[] };

const LEVEL = { ok: { color: GOOD, label: "Healthy" }, warn: { color: WARN, label: "Check" }, down: { color: DANGER, label: "Down" } } as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadWebView(): any | null {
  try {
    const native = TurboModuleRegistry.get("RNCWebViewModule") ?? NativeModules.RNCWebViewModule ?? NativeModules.RNCWebView;
    if (!native) return null;
    return require("react-native-webview").WebView;
  } catch {
    return null;
  }
}

function qrHtml(value: string): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<script src="https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js"></script>
<style>html,body{margin:0;height:100%;background:#fff;display:flex;align-items:center;justify-content:center}svg{width:92vmin;height:92vmin}</style></head>
<body><div id="q"></div><script>
try{var qr=qrcode(0,"L");qr.addData(${JSON.stringify(value)});qr.make();document.getElementById("q").innerHTML=qr.createSvgTag({cellSize:4,margin:2,scalable:true});}
catch(e){document.body.innerText="Couldn't draw the QR: "+e;}
</script></body></html>`;
}

function Qr({ value }: { value: string }) {
  const WebView = useMemo(loadWebView, []);
  if (!WebView) {
    return (
      <Pressable onPress={() => void WebBrowser.openBrowserAsync(webUrl("/admin/settings"))}>
        <Text style={fs.link}>This version of the app can't draw the QR. Open Settings on the web ›</Text>
      </Pressable>
    );
  }
  return (
    <View style={styles.qrBox}>
      <WebView originWhitelist={["*"]} source={{ html: qrHtml(value) }} style={{ flex: 1, backgroundColor: "#fff" }} scrollEnabled={false} javaScriptEnabled />
    </View>
  );
}

export function WhatsappHealthCard() {
  const [status, setStatus] = useState<WhatsappStatus | null>(null);
  const [pending, setPending] = useState<QueueRow[]>([]);
  const [failed, setFailed] = useState<QueueRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [settingsRow, setSettingsRow] = useState<{ id: string; whatsappGroupJid?: string | null } | null>(null);
  const [pickingGroup, setPickingGroup] = useState(false);

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    const client = getClient();
    // Each lookup gets its own time limit: one that stalls (a slow network
    // request, a long queue) shows as "didn't answer" instead of a card stuck
    // on "Checking…".
    const late: string[] = [];
    const LIMIT = 12_000;
    // A lookup that throws before it even starts (e.g. a table this build's
    // amplify_outputs.json doesn't know) must still end the check.
    const safe = <T,>(start: () => Promise<T>): Promise<T> => {
      try {
        return start();
      } catch (e) {
        return Promise.reject(e);
      }
    };
    const [s, p, f, rep, settings] = await Promise.all([
      withTimeout(
        getWebJson<WhatsappStatus>("/api/whatsapp/status").catch((e) => ({ configured: true, errors: [e instanceof Error ? e.message : String(e)] }) as WhatsappStatus),
        LIMIT,
        { configured: true, errors: [] } as WhatsappStatus,
        "the bot's task",
        late,
      ),
      withTimeout(outboundByStatus(client, "PENDING"), LIMIT, [] as QueueRow[], "the send queue", late),
      withTimeout(outboundByStatus(client, "FAILED", 2), LIMIT, [] as QueueRow[], "failed messages", late),
      withTimeout(
        safe(() => client.models.homeBotStatus.get({ id: "whatsapp" })).then((r) => (r.data ? ({ ...r.data, groups: parseBotGroups(r.data.groups) } as unknown as Report) : null)),
        LIMIT,
        null,
        "the bot's report",
        late,
      ),
      withTimeout(
        safe(() => client.models.homeSettings.list({ limit: 10 })).then((r) => r.data?.[0] ?? null),
        LIMIT,
        null,
        "household settings",
        late,
      ),
    ]);
    if (seq !== loadSeq.current) return; // a newer check started meanwhile
    setReport(rep);
    setSettingsRow(settings ? { id: settings.id, whatsappGroupJid: settings.whatsappGroupJid } : null);
    setStatus(late.length ? { ...s, errors: [...(s.errors ?? []), `No answer in time from ${late.join(", ")}. Tap ↻ to check again.`] } : s);
    setPending(p);
    setFailed(f.slice(-5).reverse());
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const health = status ? currentHealth(report, status.health) : null;
  const verdict = status ? whatsappVerdict({ ...status, health }, { pending: pending.length, oldestPendingAt: pending[0]?.createdAt ?? null }) : null;
  // While it's linking or starting, check again every 15 seconds (the QR rotates).
  useEffect(() => {
    if (!verdict || verdict.level === "ok") return;
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [verdict?.level, load]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(action: "restart" | "relink") {
    setBusy(action);
    try {
      await postWebJson("/api/whatsapp/action", { action });
      Alert.alert(action === "restart" ? "Restarting the bot" : "Unlinked: a new QR is on its way", "A new task takes a minute or two to start.");
      setTimeout(() => void load(), 5000);
    } catch (e) {
      Alert.alert("Didn't work", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  function act(action: "restart" | "relink") {
    if (action === "restart") return void run(action);
    Alert.alert("Link again?", "Unlink the bot from WhatsApp and show a new QR? Janet stops sending until it's scanned.", [
      { text: "Cancel", style: "cancel" },
      { text: "Unlink", style: "destructive", onPress: () => void run(action) },
    ]);
  }

  async function pickGroup(jid: string) {
    const client = getClient();
    const res = settingsRow
      ? await client.models.homeSettings.update({ id: settingsRow.id, whatsappGroupJid: jid || null })
      : await client.models.homeSettings.create({ householdTimezone: "America/Chicago", whatsappGroupJid: jid || null });
    if (res.errors?.length) return Alert.alert("Couldn't save the group", res.errors[0].message);
    Alert.alert("Household group saved", "The bot picks it up within a few minutes.");
    void load();
  }

  const h = health as Report | null;
  const groupChoice = householdGroupChoice(report?.groups ?? [], settingsRow?.whatsappGroupJid, report?.groupJid);
  const pickedGroup = groupChoice.options.find((g) => g.id === groupChoice.selected);

  return (
    <View style={fs.card}>
      <View style={fs.rowBetween}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Ionicons name="logo-whatsapp" size={18} color={GOOD} />
          <Text style={fs.cardTitle}>WhatsApp (Janet)</Text>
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

          <View style={{ gap: 3 }}>
            <Row label="Task" value={status.task ? `${status.task.lastStatus?.toLowerCase() ?? "?"}, started ${sinceLabel(status.task.startedAt)}` : "none"} />
            <Row label="WhatsApp" value={h ? `${h.status}${h.connectedAt ? `, connected ${sinceLabel(h.connectedAt)}` : ""}` : "—"} />
            {!!h?.lastDisconnectReason && h.status !== "open" && <Row label="Last disconnect" value={h.lastDisconnectReason} />}
            <Row label="Last check-in" value={sinceLabel(report?.heartbeatAt)} />
            <Row label="Last in / out" value={`${sinceLabel(h?.lastInboundAt)} / ${sinceLabel(h?.lastOutboundAt)}`} />
            <Row label="Waiting to send" value={pending.length ? `${pending.length} (oldest ${sinceLabel(pending[0].createdAt)})` : "none"} />
          </View>

          {verdict?.showQr &&
            (report?.qr ? (
              <View style={{ alignItems: "center", gap: 4 }}>
                <Qr value={report.qr} />
                <Text style={fs.muted}>Refreshes every 15 seconds (WhatsApp rotates the code).</Text>
              </View>
            ) : (
              <Pressable onPress={() => void WebBrowser.openBrowserAsync(webUrl("/admin/settings"))}>
                <Text style={fs.link}>The bot hasn't reported a QR yet. Open Settings on the web ›</Text>
              </Pressable>
            ))}

          {groupChoice.options.length > 0 && (
            <View>
              <Text style={fs.label}>Household group</Text>
              <Pressable onPress={() => setPickingGroup(true)} style={styles.select}>
                <Text style={[fs.textFlex, !pickedGroup && { color: "#999" }]} numberOfLines={1}>
                  {pickedGroup?.subject ?? "Pick the group"}
                </Text>
                <Ionicons name="chevron-down" size={16} color="#999" />
              </Pressable>
              <Text style={fs.muted}>Where messages to the household go, and where Janet answers @-mentions.</Text>
            </View>
          )}

          {failed.length > 0 && (
            <View style={{ gap: 2 }}>
              <Text style={fs.label}>Recently failed</Text>
              {failed.map((m) => (
                <Text key={m.id} style={fs.muted}>
                  {failedMessageLabel(m)}: <Text style={{ color: DANGER }}>{m.error ?? "failed"}</Text>
                </Text>
              ))}
            </View>
          )}

          {!!status.errors?.length && <Text style={[fs.muted, { color: DANGER }]}>{status.errors.join(" · ")}</Text>}

          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button label="Message log" icon="list-outline" onPress={() => router.push("/more/janet-messages")} />
            <Button label="Restart bot" icon="refresh-circle-outline" busy={busy === "restart"} disabled={!status.canRestart || !!busy} onPress={() => act("restart")} />
            <Button label="Link again (new QR)" icon="link-outline" busy={busy === "relink"} disabled={!status.canRestart || !!busy} onPress={() => act("relink")} warn />
          </View>
          {!status.canRestart && <Text style={fs.muted}>Restart and re-link appear after the next deploy (the web app learns the bot's service name then).</Text>}
        </>
      )}

      <OptionSheet
        visible={pickingGroup}
        title="Household group"
        options={groupChoice.options.map((g) => ({ value: g.id, label: g.subject }))}
        selected={groupChoice.selected}
        onPick={(v) => void pickGroup(v)}
        onClose={() => setPickingGroup(false)}
      />
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 8 }}>
      <Text style={[fs.muted, { width: 112 }]}>{label}</Text>
      <Text style={[fs.text, { flex: 1, fontSize: 13 }]}>{value}</Text>
    </View>
  );
}

function Button({ label, icon, onPress, disabled, busy, warn }: { label: string; icon: keyof typeof Ionicons.glyphMap; onPress: () => void; disabled?: boolean; busy?: boolean; warn?: boolean }) {
  const color = warn ? WARN : ACCENT;
  return (
    <Pressable onPress={onPress} disabled={disabled} style={({ pressed }) => [styles.btn, { borderColor: color }, (pressed || disabled) && fs.pressed]}>
      {busy ? <ActivityIndicator size="small" color={color} /> : <Ionicons name={icon} size={16} color={color} />}
      <Text style={{ color, fontWeight: "600", fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  qrBox: { width: 280, height: 280, backgroundColor: "#fff", borderRadius: 8, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: "#ddd" },
  select: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: "#ccc", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, marginVertical: 4 },
  btn: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7 },
});
