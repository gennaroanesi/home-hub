// A trip saved for offline use (mobile/lib/trip-offline.ts), shown when the
// phone is offline or the trip can't load: the header, legs and
// reservations (confirmation codes), checklists (ticks are queued and sent
// when back online), the pack list, and the saved files and documents.
// Sensitive documents open, and their numbers show, after Face ID.

import { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { LegRow, ReservationRow, TripHeader } from "./TripRows";
import { OfflineFileViewer, type ViewedFile } from "./OfflineFileViewer";
import { NotesText } from "./NotesField";
import { NotePageView } from "./NotePageView";
import {
  offlineDocumentNumber,
  offlineFileUri,
  offlineTripDirUri,
  queueOfflineTick,
  queuedTicks,
  unlockSensitive,
} from "../lib/trip-offline";
import { formatBytes, formatSavedAgo, withQueuedTicks, type OfflineFile, type OfflineTripPack, type QueuedTick } from "../../lib/trip-offline";
import type { Trip, TripLeg, TripReservation } from "../lib/trip";

const ACCENT = "#735f55";

export function OfflineTripView({ pack, reason }: { pack: OfflineTripPack; reason: "offline" | "failed" }) {
  const [ticks, setTicks] = useState<QueuedTick[]>([]);
  const [open, setOpen] = useState<string | null>(pack.checklists[0]?.id ?? null);
  const [packOpen, setPackOpen] = useState(false);
  const [artifactOpen, setArtifactOpen] = useState<string | null>(null);
  const [viewing, setViewing] = useState<ViewedFile | null>(null);
  const [numbers, setNumbers] = useState<Record<string, string>>({});

  useEffect(() => {
    void queuedTicks(pack.tripId).then(setTicks);
  }, [pack.tripId]);

  const checklists = useMemo(() => withQueuedTicks(pack.checklists, ticks), [pack.checklists, ticks]);
  const attachments = pack.files.filter((f) => f.kind === "attachment");
  const documents = pack.files.filter((f) => f.kind === "document");

  async function tick(checklistId: string, itemId: string, done: boolean) {
    await queueOfflineTick({ tripId: pack.tripId, checklistId, itemId, done });
    setTicks(await queuedTicks(pack.tripId));
  }

  async function openFile(f: OfflineFile) {
    const uri = offlineFileUri(pack, f);
    if (!uri) {
      Alert.alert("Not saved", f.error ?? "This file wasn't saved on the phone.");
      return;
    }
    if (f.sensitive) {
      const ok = await unlockSensitive(`Open ${f.label}`);
      if (!ok.ok) {
        if (ok.error !== "Cancelled") Alert.alert("Can't open it", ok.error);
        return;
      }
    }
    setViewing({ uri, dirUri: offlineTripDirUri(pack.tripId), title: f.label, contentType: f.contentType });
  }

  async function showNumber(f: OfflineFile) {
    if (numbers[f.id]) {
      setNumbers(({ [f.id]: _, ...rest }) => rest);
      return;
    }
    if (f.sensitive) {
      const ok = await unlockSensitive(`Show the number of ${f.label}`);
      if (!ok.ok) {
        if (ok.error !== "Cancelled") Alert.alert("Can't show it", ok.error);
        return;
      }
    }
    const n = await offlineDocumentNumber(f);
    if (n) setNumbers((prev) => ({ ...prev, [f.id]: n }));
    else Alert.alert("Not saved", "The number isn't saved on this phone.");
  }

  const pending = ticks.length;

  return (
    <View>
      <View style={styles.banner}>
        <Ionicons name="cloud-offline-outline" size={16} color="#6b5a2a" />
        <Text style={styles.bannerText}>
          {reason === "offline" ? "Offline" : "Couldn't load the trip"} · showing the copy saved {formatSavedAgo(pack.savedAt)}
          {pending > 0 ? ` · ${pending} tick${pending === 1 ? "" : "s"} to send` : ""}
        </Text>
      </View>

      <TripHeader trip={pack.trip as unknown as Trip} />

      {pack.legs.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>Legs</Text>
          <View style={styles.card}>
            {pack.legs.map((l, i) => (
              <LegRow key={String(l.id)} leg={l as unknown as TripLeg} divider={i < pack.legs.length - 1} />
            ))}
          </View>
        </>
      )}

      {pack.reservations.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>Reservations</Text>
          <View style={styles.card}>
            {pack.reservations.map((r, i) => (
              <ReservationRow key={String(r.id)} reservation={r as unknown as TripReservation} divider={i < pack.reservations.length - 1} />
            ))}
          </View>
        </>
      )}

      {documents.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>Documents</Text>
          <View style={styles.card}>
            {documents.map((f, i) => (
              <View key={f.id} style={[styles.fileRow, i < documents.length - 1 && styles.divider]}>
                <Pressable style={styles.fileMain} onPress={() => void openFile(f)} disabled={!f.localName}>
                  <Ionicons name={f.sensitive ? "lock-closed-outline" : "document-text-outline"} size={20} color={ACCENT} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fileTitle}>{f.label}</Text>
                    <Text style={styles.fileMeta}>
                      {f.localName ? [f.sensitive ? "Face ID" : null, f.expiresDate ? `expires ${f.expiresDate}` : null].filter(Boolean).join(" · ") || "Saved" : f.error ?? "No file"}
                    </Text>
                    {numbers[f.id] && (
                      <Text style={styles.number} selectable>
                        {numbers[f.id]}
                      </Text>
                    )}
                  </View>
                </Pressable>
                {f.hasNumber && (
                  <Pressable onPress={() => void showNumber(f)} hitSlop={8} style={styles.numberBtn}>
                    <Text style={styles.numberBtnText}>{numbers[f.id] ? "Hide" : "Number"}</Text>
                  </Pressable>
                )}
              </View>
            ))}
          </View>
        </>
      )}

      {checklists.length > 0 && <Text style={styles.sectionLabel}>Checklists</Text>}
      {checklists.map((c) => {
        const done = c.items.filter((i) => i.isDone).length;
        const isOpen = open === c.id;
        const sections: [string | null, typeof c.items][] = [];
        for (const it of c.items) {
          const found = sections.find(([s]) => s === it.section);
          if (found) found[1].push(it);
          else sections.push([it.section, [it]]);
        }
        return (
          <View key={c.id} style={styles.card}>
            <Pressable onPress={() => setOpen(isOpen ? null : c.id)} style={styles.cardHeader}>
              <Ionicons name={isOpen ? "chevron-down" : "chevron-forward"} size={16} color="#999" />
              <Text style={styles.cardTitle} numberOfLines={1}>
                {c.name}
              </Text>
              <Text style={[styles.progress, c.items.length > 0 && done === c.items.length && { color: "#3a7d44" }]}>
                {done}/{c.items.length}
              </Text>
            </Pressable>
            {isOpen &&
              sections.map(([section, items]) => (
                <View key={section ?? "_"}>
                  {section && <Text style={styles.checkSection}>{section}</Text>}
                  {items.map((it) => (
                    <Pressable key={it.id} onPress={() => void tick(c.id, it.id, !it.isDone)} style={styles.itemRow}>
                      <Ionicons name={it.isDone ? "checkbox" : "square-outline"} size={22} color={it.isDone ? ACCENT : "#bbb"} />
                      <Text style={[styles.itemText, it.isDone && styles.itemDone]}>{it.text}</Text>
                    </Pressable>
                  ))}
                </View>
              ))}
          </View>
        );
      })}

      {pack.packList && pack.packList.pieces.length > 0 && (
        <View style={styles.card}>
          <Pressable onPress={() => setPackOpen(!packOpen)} style={styles.cardHeader}>
            <Ionicons name={packOpen ? "chevron-down" : "chevron-forward"} size={16} color="#999" />
            <Text style={styles.cardTitle}>My pack list</Text>
            <Text style={styles.progress}>{pack.packList.counts ?? `${pack.packList.pieces.length} pieces`}</Text>
          </Pressable>
          {packOpen && (
            <View style={{ paddingBottom: 8 }}>
              {pack.packList.pieces.map((p, i) => (
                <View key={`${p.name}-${i}`} style={styles.itemRow}>
                  <Ionicons name={p.packed ? "checkmark-circle" : "ellipse-outline"} size={18} color={p.packed ? ACCENT : "#bbb"} />
                  <Text style={styles.itemText}>
                    {p.name}
                    {p.copies > 1 ? ` ×${p.copies}` : ""}
                  </Text>
                  {p.category && <Text style={styles.fileMeta}>{p.category}</Text>}
                </View>
              ))}
              {pack.packList.looks.length > 0 && <Text style={styles.checkSection}>Looks</Text>}
              {pack.packList.looks.map((l, i) => (
                <View key={i} style={styles.lookRow}>
                  <Text style={styles.fileTitle}>{[l.date, l.title].filter(Boolean).join(" · ")}</Text>
                  <Text style={styles.fileMeta}>{l.pieces.join(", ")}</Text>
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      {(pack.artifacts ?? []).length > 0 && <Text style={styles.sectionLabel}>Artifacts</Text>}
      {(pack.artifacts ?? []).map((a) => {
        const isOpen = artifactOpen === a.id;
        return (
          <View key={a.id} style={styles.card}>
            <Pressable onPress={() => setArtifactOpen(isOpen ? null : a.id)} style={styles.cardHeader}>
              <Ionicons name={isOpen ? "chevron-down" : "chevron-forward"} size={16} color="#999" />
              <Text style={styles.cardTitle} numberOfLines={1}>
                {a.title ?? (a.format === "PAGE" ? "Page" : "Untitled")}
              </Text>
            </Pressable>
            {isOpen &&
              (a.format === "PAGE" ? (
                <View style={styles.page}>
                  <NotePageView noteId={a.id} html={a.content} pageState={a.pageState ?? null} readOnly />
                </View>
              ) : (
                <View style={styles.markdown}>
                  <NotesText content={a.content} />
                </View>
              ))}
          </View>
        );
      })}

      {attachments.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>Files</Text>
          <View style={styles.card}>
            {attachments.map((f, i) => (
              <Pressable key={f.id} onPress={() => void openFile(f)} style={[styles.fileRow, i < attachments.length - 1 && styles.divider]}>
                <View style={styles.fileMain}>
                  <Ionicons name={f.contentType?.startsWith("image/") ? "image-outline" : "document-outline"} size={20} color={ACCENT} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fileTitle} numberOfLines={1}>
                      {f.filename}
                    </Text>
                    <Text style={styles.fileMeta}>{f.localName ? [f.label, formatBytes(f.sizeBytes)].filter(Boolean).join(" · ") : f.error ?? "Not saved"}</Text>
                  </View>
                </View>
              </Pressable>
            ))}
          </View>
        </>
      )}

      <OfflineFileViewer file={viewing} onClose={() => setViewing(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#fbf3dc", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, marginBottom: 12 },
  bannerText: { flex: 1, color: "#6b5a2a", fontSize: 13 },
  sectionLabel: { fontSize: 12, fontWeight: "600", color: "#888", textTransform: "uppercase", letterSpacing: 0.5, marginTop: 8, marginBottom: 6 },
  card: { backgroundColor: "#fff", borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: "#e5e5e5", marginBottom: 8, overflow: "hidden" },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 12 },
  cardTitle: { flex: 1, fontSize: 16, fontWeight: "500", color: "#222" },
  progress: { fontSize: 13, color: "#888" },
  checkSection: { fontSize: 12, fontWeight: "600", color: "#999", paddingHorizontal: 14, paddingTop: 8, paddingBottom: 2, textTransform: "uppercase" },
  itemRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 8 },
  itemText: { flex: 1, fontSize: 15, color: "#222" },
  itemDone: { color: "#aaa", textDecorationLine: "line-through" },
  page: { height: 520, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#eee" },
  markdown: { paddingHorizontal: 14, paddingBottom: 12 },
  lookRow: { paddingHorizontal: 14, paddingVertical: 6 },
  fileRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 12, gap: 10 },
  fileMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#eee" },
  fileTitle: { fontSize: 15, color: "#222", fontWeight: "500" },
  fileMeta: { fontSize: 12, color: "#888", marginTop: 2 },
  number: { fontFamily: "Menlo", fontSize: 15, color: "#222", marginTop: 4 },
  numberBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: "#f3efec" },
  numberBtnText: { color: ACCENT, fontWeight: "600", fontSize: 13 },
});
