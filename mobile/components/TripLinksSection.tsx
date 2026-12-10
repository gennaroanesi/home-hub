// A trip's linked vault documents and artifacts on the phone (the web's
// components/trip-links-section.tsx): list_trip_links / set_trip_links
// (lib/ops/trip-links.ts). A document opens its screen (Face ID / Duo
// there for sensitive ones), an artifact its screen; "+" links one
// through a searchable sheet; suggestions are the trip's people's travel
// documents not linked yet. Linked documents are what "Save for offline"
// saves (OfflineTripCard).

import { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";

import { callOp, type OpCallResult } from "../lib/ops";
import { OptionSheet } from "./wardrobe/shared";

type Links = Extract<OpCallResult<"list_trip_links">, { result: unknown }>["result"];

const ACCENT = "#735f55";

export function TripLinksSection({ tripId, onChanged }: { tripId: string; onChanged?: () => void }) {
  const [links, setLinks] = useState<Links | null>(null);
  const [picking, setPicking] = useState<"doc" | "artifact" | null>(null);

  const load = useCallback(async () => {
    const r = await callOp("list_trip_links", { tripId, withChoices: true });
    if (!("error" in r)) setLinks(r.result);
  }, [tripId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(input: { addDocumentIds?: string[]; removeDocumentIds?: string[]; addNoteIds?: string[]; removeNoteIds?: string[] }) {
    const r = await callOp("set_trip_links", { tripId, ...input });
    if ("error" in r) Alert.alert("Not saved", r.error);
    else {
      await load();
      onChanged?.();
    }
  }

  function confirmUnlink(title: string, input: Parameters<typeof change>[0]) {
    Alert.alert(`Unlink ${title}?`, "It stays where it is; it just won't show on this trip.", [
      { text: "Cancel", style: "cancel" },
      { text: "Unlink", style: "destructive", onPress: () => void change(input) },
    ]);
  }

  if (!links) return null;
  const linkedDocs = new Set(links.documents.map((d) => d.id));
  const linkedArtifacts = links.artifacts.filter((a) => a.via === "LINKED");
  const linkedNotes = new Set(linkedArtifacts.map((a) => a.id));

  return (
    <View>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionLabel}>Documents</Text>
        <Pressable onPress={() => setPicking("doc")} hitSlop={12}>
          <Ionicons name="add-circle-outline" size={22} color={ACCENT} />
        </Pressable>
      </View>
      {links.documents.length === 0 && links.suggestedDocuments.length === 0 ? (
        <Text style={styles.empty}>No documents linked.</Text>
      ) : (
        <View style={styles.card}>
          {links.documents.map((d, i) => (
            <Pressable
              key={d.id}
              onPress={() => router.push(`/more/documents/${d.id}` as never)}
              onLongPress={() => confirmUnlink(d.title, { removeDocumentIds: [d.id] })}
              style={[styles.row, (i < links.documents.length - 1 || links.suggestedDocuments.length > 0) && styles.divider]}
            >
              <Ionicons name={d.sensitive ? "lock-closed-outline" : "document-text-outline"} size={18} color={ACCENT} />
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>{d.title}</Text>
                {d.expiresDate && (
                  <Text style={[styles.meta, d.expiresBeforeTripEnds && { color: "#b3261e" }]}>
                    {d.expiresBeforeTripEnds ? `Expires ${d.expiresDate}, during the trip` : `Expires ${d.expiresDate}`}
                  </Text>
                )}
              </View>
              <Pressable hitSlop={10} onPress={() => confirmUnlink(d.title, { removeDocumentIds: [d.id] })}>
                <Ionicons name="close" size={18} color="#bbb" />
              </Pressable>
            </Pressable>
          ))}
          {links.suggestedDocuments.length > 0 && (
            <View style={styles.suggest}>
              <Text style={styles.meta}>Suggested</Text>
              <View style={styles.chips}>
                {links.suggestedDocuments.map((d) => (
                  <Pressable key={d.id} onPress={() => void change({ addDocumentIds: [d.id] })} style={styles.chip}>
                    <Ionicons name="add" size={14} color={ACCENT} />
                    <Text style={styles.chipText}>{d.title}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          )}
        </View>
      )}

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionLabel}>Linked artifacts</Text>
        <Pressable onPress={() => setPicking("artifact")} hitSlop={12}>
          <Ionicons name="add-circle-outline" size={22} color={ACCENT} />
        </Pressable>
      </View>
      {linkedArtifacts.length === 0 ? (
        <Text style={styles.empty}>Link an existing artifact without moving it.</Text>
      ) : (
        <View style={styles.card}>
          {linkedArtifacts.map((a, i) => (
            <Pressable
              key={a.id}
              onPress={() => router.push(`/more/notes/${a.id}` as never)}
              style={[styles.row, i < linkedArtifacts.length - 1 && styles.divider]}
            >
              <Ionicons name={a.format === "PAGE" ? "browsers-outline" : "reader-outline"} size={18} color={ACCENT} />
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>{a.title ?? "Untitled"}</Text>
                {!!a.preview && (
                  <Text style={styles.meta} numberOfLines={1}>
                    {a.preview}
                  </Text>
                )}
              </View>
              <Pressable hitSlop={10} onPress={() => confirmUnlink(a.title ?? "this artifact", { removeNoteIds: [a.id] })}>
                <Ionicons name="close" size={18} color="#bbb" />
              </Pressable>
            </Pressable>
          ))}
        </View>
      )}

      <OptionSheet
        visible={picking === "doc"}
        title="Link a document"
        options={(links.choices?.documents ?? [])
          .filter((d) => !linkedDocs.has(d.id))
          .map((d) => ({ value: d.id, label: d.title, description: [d.type, d.sensitive ? "sensitive" : null].filter(Boolean).join(" · ") || undefined }))}
        onPick={(id) => {
          setPicking(null);
          void change({ addDocumentIds: [id] });
        }}
        onClose={() => setPicking(null)}
      />
      <OptionSheet
        visible={picking === "artifact"}
        title="Link an artifact"
        options={(links.choices?.artifacts ?? [])
          .filter((a) => !linkedNotes.has(a.id))
          .map((a) => ({ value: a.id, label: a.title, description: a.format === "PAGE" ? "Page" : undefined }))}
        onPick={(id) => {
          setPicking(null);
          void change({ addNoteIds: [id] });
        }}
        onClose={() => setPicking(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8, marginBottom: 6 },
  sectionLabel: { fontSize: 12, fontWeight: "600", color: "#888", textTransform: "uppercase", letterSpacing: 0.5 },
  empty: { color: "#888", paddingVertical: 10, textAlign: "center" },
  card: { backgroundColor: "#fff", borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: "#e5e5e5", marginBottom: 8, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#eee" },
  title: { fontSize: 15, color: "#222", fontWeight: "500" },
  meta: { fontSize: 12, color: "#888", marginTop: 2 },
  suggest: { paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "#f3efec", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  chipText: { color: ACCENT, fontSize: 13, fontWeight: "500" },
});
