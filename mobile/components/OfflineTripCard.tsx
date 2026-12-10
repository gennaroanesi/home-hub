// "Save for offline" on the trip screen: whether the trip is saved on the
// phone (and when), and a sheet to pick its documents and save / update /
// remove it (mobile/lib/trip-offline.ts). Sensitive documents take one
// Duo push when saving and open offline with Face ID.

import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";

import { listTripDocuments, loadOfflinePack, removeOfflinePack, saveTripOffline } from "../lib/trip-offline";
import { documentIsSensitive } from "../../lib/documents";
import { formatSavedAgo, offlineDocumentIds, tripDocumentChoices, type OfflineTripPack, type PickableDocument } from "../../lib/trip-offline";

const ACCENT = "#735f55";

interface TripLike {
  id: string;
  startDate: string;
  endDate: string;
  participantIds?: (string | null)[] | null;
  documentIds?: (string | null)[] | null;
}

export function OfflineTripCard({ trip }: { trip: TripLike }) {
  const [pack, setPack] = useState<OfflineTripPack | null>(null);
  const [sheet, setSheet] = useState(false);

  const reload = useCallback(() => void loadOfflinePack(trip.id).then(setPack), [trip.id]);
  useEffect(reload, [reload]);

  const files = pack?.files.filter((f) => f.localName).length ?? 0;
  const missing = pack?.files.filter((f) => !f.localName && f.kind === "document" && !f.hasNumber).length ?? 0;

  return (
    <>
      <Pressable onPress={() => setSheet(true)} style={({ pressed }) => [styles.card, pressed && { opacity: 0.7 }]}>
        <Ionicons name={pack ? "cloud-done-outline" : "cloud-download-outline"} size={20} color={ACCENT} />
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{pack ? "Saved for offline" : "Save for offline"}</Text>
          <Text style={styles.meta}>
            {pack
              ? `${formatSavedAgo(pack.savedAt)} · ${files} file${files === 1 ? "" : "s"}${missing ? ` · ${missing} need Duo` : ""}`
              : "Trip, checklists, files and documents on this phone"}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color="#bbb" />
      </Pressable>
      <OfflineTripSheet
        visible={sheet}
        trip={trip}
        pack={pack}
        onClose={() => setSheet(false)}
        onChanged={(p) => setPack(p)}
      />
    </>
  );
}

function OfflineTripSheet({
  visible,
  trip,
  pack,
  onClose,
  onChanged,
}: {
  visible: boolean;
  trip: TripLike;
  pack: OfflineTripPack | null;
  onClose: () => void;
  onChanged: (pack: OfflineTripPack | null) => void;
}) {
  const [docs, setDocs] = useState<PickableDocument[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setDocs(null);
    listTripDocuments()
      .then((all) => {
        const choice = tripDocumentChoices(all, trip);
        setDocs(choice.offered);
        setPicked(new Set(pack ? offlineDocumentIds(pack.documentIds, trip) : choice.picked));
      })
      .catch((e) => {
        setDocs([]);
        Alert.alert("Couldn't list documents", e instanceof Error ? e.message : String(e));
      });
  }, [visible, trip, pack]);

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function save() {
    setBusy(true);
    try {
      const { pack: saved, problems } = await saveTripOffline(trip.id, { documentIds: [...picked], askDuo: true, onStatus: setStatus });
      onChanged(saved);
      if (problems.length) Alert.alert("Saved, with gaps", `Couldn't save: ${problems.join(", ")}. The rest is on the phone.`);
      else onClose();
    } catch (e) {
      Alert.alert("Couldn't save it", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setStatus(null);
    }
  }

  function remove() {
    Alert.alert("Remove from this phone?", "The trip stays in Home Hub; only the offline copy and its files go.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: async () => {
          await removeOfflinePack(trip.id);
          onChanged(null);
          onClose();
        },
      },
    ]);
  }

  const sensitivePicked = (docs ?? []).filter((d) => (picked.has(d.id) || (trip.documentIds ?? []).includes(d.id)) && documentIsSensitive(d)).length;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.sheet} edges={["bottom"]}>
        <View style={styles.sheetHeader}>
          <Pressable onPress={onClose} hitSlop={12} disabled={busy}>
            <Text style={styles.cancel}>Close</Text>
          </Pressable>
          <Text style={styles.sheetTitle}>Offline</Text>
          <View style={{ width: 44 }} />
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32 }}>
          <Text style={styles.help}>
            Saves the trip, its flights and hotels, checklists, artifacts, your pack list, the files attached to them and the documents ticked here on this
            phone. It refreshes on its own while you're online and is deleted the day after the trip ends. Checklist ticks made offline are sent when
            you're back online.
          </Text>
          <Text style={styles.label}>Documents</Text>
          {docs === null ? (
            <ActivityIndicator style={{ marginVertical: 12 }} />
          ) : docs.length === 0 ? (
            <Text style={styles.help}>No documents in the vault.</Text>
          ) : (
            <View style={styles.list}>
              {docs.map((d, i) => {
                // Documents linked to the trip are always saved (unlink them on the trip to leave them out).
                const linked = (trip.documentIds ?? []).includes(d.id);
                const on = linked || picked.has(d.id);
                const saved = pack?.files.find((f) => f.documentId === d.id);
                return (
                  <Pressable key={d.id} onPress={() => toggle(d.id)} style={[styles.row, i < docs.length - 1 && styles.divider]} disabled={busy || linked}>
                    <Ionicons name={on ? "checkbox" : "square-outline"} size={22} color={on ? ACCENT : "#bbb"} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle}>{d.title}</Text>
                      <Text style={styles.meta}>
                        {[
                          linked ? "Linked to the trip" : null,
                          documentIsSensitive(d) ? "Sensitive · Face ID offline" : null,
                          d.expiresDate ? (d.expiresDate < trip.endDate ? `expires ${d.expiresDate}, before the trip ends` : `expires ${d.expiresDate}`) : null,
                          saved ? (saved.localName || saved.hasNumber ? "saved" : saved.error ?? "not saved") : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                    {documentIsSensitive(d) && <Ionicons name="lock-closed-outline" size={16} color="#999" />}
                  </Pressable>
                );
              })}
            </View>
          )}

          {status && (
            <View style={styles.status}>
              <ActivityIndicator size="small" />
              <Text style={styles.statusText}>{status}</Text>
            </View>
          )}

          <Pressable onPress={() => void save()} disabled={busy || docs === null} style={[styles.primary, (busy || docs === null) && { opacity: 0.5 }]}>
            <Text style={styles.primaryText}>{pack ? "Update the saved copy" : "Save on this phone"}</Text>
          </Pressable>
          {sensitivePicked > 0 && (
            <Text style={styles.hint}>
              One Duo push approves the {sensitivePicked} sensitive document{sensitivePicked === 1 ? "" : "s"}.
            </Text>
          )}
          {pack && (
            <Pressable onPress={remove} disabled={busy} style={styles.secondary}>
              <Text style={styles.secondaryText}>Remove from this phone</Text>
            </Pressable>
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#fff",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#e5e5e5",
  },
  title: { fontSize: 15, color: "#222", fontWeight: "500" },
  meta: { fontSize: 12, color: "#888", marginTop: 2 },
  sheet: { flex: 1, backgroundColor: "#f7f7f7" },
  sheetHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e5e5e5", backgroundColor: "#fff" },
  sheetTitle: { fontSize: 17, fontWeight: "600" },
  cancel: { color: ACCENT, fontSize: 16 },
  help: { color: "#666", fontSize: 13, lineHeight: 19, marginBottom: 12 },
  label: { fontSize: 12, fontWeight: "600", color: "#888", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 },
  list: { backgroundColor: "#fff", borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: "#e5e5e5", marginBottom: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 11 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#eee" },
  rowTitle: { fontSize: 15, color: "#222" },
  status: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  statusText: { flex: 1, color: "#444", fontSize: 13 },
  primary: { backgroundColor: ACCENT, borderRadius: 12, paddingVertical: 14, alignItems: "center" },
  primaryText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  hint: { color: "#888", fontSize: 12, textAlign: "center", marginTop: 8 },
  secondary: { paddingVertical: 14, alignItems: "center", marginTop: 8 },
  secondaryText: { color: "#b3261e", fontSize: 15 },
});
