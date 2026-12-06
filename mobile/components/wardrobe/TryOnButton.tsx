// Generate / regenerate a look's try-on image on the phone, the twin of the
// web TryOnPreview's controls (components/wardrobe/try-on-preview.tsx): the
// requestWardrobeTryOn mutation starts a render (regenerate skips the cache),
// then the homeWardrobeTryOn job is polled until READY or FAILED. The parent
// shows the image and keeps it only while the pieces match.

import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { getClient } from "../../lib/amplify";
import { ACCENT } from "./shared";

export interface TryOnResult {
  key: string;
  jobId: string;
  itemIds: string[];
}

export function TryOnButton({
  personId,
  itemIds,
  instructions,
  label,
  disabled,
  onReady,
}: {
  personId: string;
  itemIds: string[];
  instructions: string;
  label: string;
  disabled?: boolean;
  onReady: (r: TryOnResult) => void;
}) {
  const [jobId, setJobId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  async function start() {
    setBusy(true);
    setError("");
    setStatus(null);
    setJobId("");
    try {
      const { data, errors } = await getClient().mutations.requestWardrobeTryOn({
        personId,
        itemIds,
        stylingInstructions: instructions.trim() || null,
        regenerate: true,
      });
      if (errors?.length || data?.error || !data?.jobId) throw new Error(data?.error || errors?.[0]?.message || "Couldn't start the try-on.");
      setJobId(data.jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!jobId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const { data, errors } = await getClient().models.homeWardrobeTryOn.get({ id: jobId });
        if (disposed) return;
        if (errors?.length) throw new Error(errors[0].message);
        if (!data) throw new Error("Try-on not found. Try again.");
        setStatus(data.status ?? null);
        if (data.status === "READY" && data.previewImageKey) {
          setBusy(false);
          readyRef.current({ key: data.previewImageKey, jobId: data.id, itemIds: (data.itemIds ?? []).filter((x): x is string => !!x) });
          return;
        }
        if (data.status === "FAILED") {
          setBusy(false);
          setError(data.error || "The try-on failed. Try again.");
          return;
        }
        if (Date.now() - new Date(data.updatedAt).getTime() > 10 * 60_000) {
          setBusy(false);
          setError("This try-on timed out. Try again.");
          return;
        }
        timer = setTimeout(poll, 4000);
      } catch (err) {
        if (!disposed) {
          setBusy(false);
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  return (
    <View style={{ gap: 4 }}>
      <Pressable onPress={() => void start()} disabled={busy || disabled} style={[st.btn, (busy || disabled) && { opacity: 0.5 }]}>
        {busy ? <ActivityIndicator size="small" color={ACCENT} /> : <Ionicons name="sparkles" size={14} color={ACCENT} />}
        <Text style={st.btnText}>{busy ? (status === "PROCESSING" ? "Rendering the outfit…" : "Preparing…") : error ? "Try again" : label}</Text>
      </Pressable>
      {busy && <Text style={st.hint}>Takes about a minute. Keep this open; it shows here when it's done.</Text>}
      {!!error && <Text style={st.error}>{error}</Text>}
    </View>
  );
}

const st = StyleSheet.create({
  btn: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: "#f3eeea" },
  btnText: { color: ACCENT, fontWeight: "600", fontSize: 14 },
  hint: { fontSize: 12, color: "#999" },
  error: { fontSize: 13, color: "#c44" },
});
