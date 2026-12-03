// The reminders that belong to one record (a task, an event or a trip):
// the phone's twin of the web's components/reminders-section.tsx. Lists
// them through list_reminders filtered by parentType + parentId (every
// status), "Add reminder" opens ReminderFormModal pre-filled with
// `defaults` (lib/reminder-defaults.ts: buildReminderDefaultsForTask /
// ...ForEvent / ...ForTrip) and linked to the record, a tap edits one
// (pause / resume and delete are in the editor), and the trash icon
// deletes it (delete_reminder). Only for a saved record: pass its id.
//
//   <RemindersSection
//     parentType="TRIP"
//     parentId={trip.id}
//     defaults={buildReminderDefaultsForTrip({ name: trip.name, startDate: trip.startDate, participantIds })}
//   />

import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { callOp } from "../lib/ops";
import { ReminderFormModal, type PhoneReminder } from "./ReminderFormModal";
import { reminderSummary } from "../../lib/reminders";
import type { ReminderModalInitialValues, ReminderParentType } from "../../lib/reminder-defaults";

const ACCENT = "#735f55";
const STATUS_COLORS: Record<string, string> = { PENDING: "#4e5e53", PAUSED: "#a78a4f", EXPIRED: "#888", CANCELLED: "#c44" };

export interface RemindersSectionProps {
  parentType: ReminderParentType;
  /** The saved record's id; nothing renders without one. */
  parentId: string | null | undefined;
  /** What a new reminder starts with (name, time, who); the parent link is added here. */
  defaults?: ReminderModalInitialValues;
  /** Heading; "Reminders" by default. */
  title?: string;
}

function nextLabel(r: PhoneReminder): string | null {
  if (r.status === "PAUSED") return "paused";
  if (!r.next) return null;
  return `next ${new Date(r.next).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

export function RemindersSection({ parentType, parentId, defaults, title = "Reminders" }: RemindersSectionProps) {
  const [reminders, setReminders] = useState<PhoneReminder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // null = closed, "new" = creating, else the one being edited.
  const [editing, setEditing] = useState<PhoneReminder | "new" | null>(null);

  const load = useCallback(async () => {
    if (!parentId) return setReminders([]);
    const res = await callOp("list_reminders", { status: "ALL", parentType, parentId });
    if ("error" in res) return setError(res.error);
    setError(null);
    setReminders(res.result.reminders);
  }, [parentType, parentId]);

  useEffect(() => {
    void load();
  }, [load]);

  function confirmDelete(r: PhoneReminder) {
    Alert.alert("Delete reminder?", `"${r.name}" will be removed.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const res = await callOp("delete_reminder", { reminderId: r.id });
          if ("error" in res) return Alert.alert("Delete failed", res.error);
          setReminders((prev) => (prev ?? []).filter((x) => x.id !== r.id));
        },
      },
    ]);
  }

  if (!parentId) return null;

  return (
    <View style={styles.section}>
      <View style={styles.header}>
        <Text style={styles.title}>
          {title}
          {reminders?.length ? ` (${reminders.length})` : ""}
        </Text>
        <Pressable onPress={() => setEditing("new")} hitSlop={8} style={({ pressed }) => [styles.addBtn, pressed && styles.pressed]}>
          <Ionicons name="add" size={14} color={ACCENT} />
          <Text style={styles.addText}>Add reminder</Text>
        </Pressable>
      </View>

      {reminders === null && !error ? (
        <ActivityIndicator style={{ alignSelf: "flex-start" }} />
      ) : error ? (
        <Text style={styles.muted}>{error}</Text>
      ) : reminders?.length === 0 ? (
        <Text style={styles.muted}>No reminders yet.</Text>
      ) : (
        (reminders ?? []).map((r) => {
          const what = reminderSummary(r);
          const next = nextLabel(r);
          const status = r.status ?? "PENDING";
          return (
            <Pressable key={r.id} onPress={() => setEditing(r)} style={({ pressed }) => [styles.row, status !== "PENDING" && styles.dim, pressed && styles.pressed]}>
              <View style={{ flex: 1, gap: 2 }}>
                <View style={styles.nameRow}>
                  <Text style={styles.name} numberOfLines={1}>
                    {r.name}
                  </Text>
                  {status !== "PENDING" && (
                    <View style={[styles.badge, { backgroundColor: STATUS_COLORS[status] ?? "#888" }]}>
                      <Text style={styles.badgeText}>{status}</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.muted}>
                  {r.when || "—"} · {r.to === "household" ? "Household" : r.to}
                  {next ? ` · ${next}` : ""}
                </Text>
                {!!what && (
                  <Text style={styles.what} numberOfLines={3}>
                    {what}
                  </Text>
                )}
              </View>
              <Pressable onPress={() => confirmDelete(r)} hitSlop={8} accessibilityLabel="Delete reminder">
                <Ionicons name="trash-outline" size={18} color="#c44" />
              </Pressable>
            </Pressable>
          );
        })
      )}

      <ReminderFormModal
        visible={editing !== null}
        reminder={editing === "new" ? null : editing}
        initialValues={{ ...defaults, parentType, parentId }}
        onClose={() => setEditing(null)}
        onSaved={() => void load()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 6, marginTop: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 12, fontWeight: "600", color: "#888", textTransform: "uppercase", letterSpacing: 0.5 },
  addBtn: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1, borderColor: ACCENT },
  addText: { color: ACCENT, fontSize: 12, fontWeight: "600" },
  pressed: { opacity: 0.5 },
  muted: { fontSize: 12, color: "#888" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#fff",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#ddd",
  },
  dim: { opacity: 0.7 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { fontSize: 15, color: "#222", flexShrink: 1 },
  what: { fontSize: 13, color: "#555" },
  badge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  badgeText: { color: "#fff", fontSize: 9, fontWeight: "600", letterSpacing: 0.5 },
});
