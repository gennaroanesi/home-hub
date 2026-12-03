// Reminders (lib/reminders.ts): the phone's twin of the web /reminders.
// Lists them through list_reminders (Active / All filter), "+" creates one
// and a tap edits it in ReminderFormModal (when, what, who, channels; pause /
// resume and delete there too); a long press offers pause / resume and
// delete straight away. Every write goes through the ops (save_reminder,
// set_reminder_status, delete_reminder).
//
// Lives outside the (tabs) group so it stacks on top of the tabbar
// when the user navigates from More.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp } from "../../../lib/ops";
import { ReminderFormModal, type PhoneReminder } from "../../../components/ReminderFormModal";
import { CHANNEL_LABELS, reminderSummary, type ReminderChannel } from "../../../../lib/reminders";

type Reminder = PhoneReminder;
type StatusFilter = "active" | "all";

const STATUS_COLORS: Record<string, string> = {
  PENDING: "#4e5e53",
  PAUSED: "#a78a4f",
  EXPIRED: "#888",
  CANCELLED: "#c44",
};

export default function Reminders() {
  // The reminder open in the editor: null = closed, "new" = creating.
  const [editing, setEditing] = useState<Reminder | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");

  const load = useCallback(async () => {
    // Every status; the Active filter is applied here. Sorted by next fire.
    const res = await callOp("list_reminders", { status: "ALL" });
    if ("error" in res) setError(res.error);
    else {
      setError(null);
      setReminders(res.result.reminders);
    }
    setLoading(false);
  }, []);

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

  const visible = useMemo(() => {
    if (statusFilter === "all") return reminders;
    return reminders.filter(
      (r) => r.status === "PENDING" || r.status === "PAUSED"
    );
  }, [reminders, statusFilter]);

  function openActions(r: Reminder) {
    const isActive = r.status === "PENDING" || r.status === "PAUSED";
    const buttons: { text: string; onPress?: () => void; style?: "destructive" | "cancel" }[] = [];
    buttons.push({ text: "Edit", onPress: () => setEditing(r) });
    if (isActive) {
      buttons.push({
        text: r.status === "PAUSED" ? "Resume" : "Pause",
        onPress: () => toggleStatus(r),
      });
    }
    buttons.push({
      text: "Delete",
      style: "destructive",
      onPress: () => confirmDelete(r),
    });
    buttons.push({ text: "Cancel", style: "cancel" });
    Alert.alert(r.name, undefined, buttons, { cancelable: true });
  }

  async function toggleStatus(r: Reminder) {
    const next = r.status === "PAUSED" ? "PENDING" : "PAUSED";
    setReminders((prev) =>
      prev.map((x) => (x.id === r.id ? { ...x, status: next } : x))
    );
    const res = await callOp("set_reminder_status", { reminderId: r.id, status: next });
    if ("error" in res) Alert.alert("Update failed", res.error);
    void load();
  }

  function confirmDelete(r: Reminder) {
    Alert.alert("Delete reminder?", `"${r.name}" will be removed.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const res = await callOp("delete_reminder", { reminderId: r.id });
          if ("error" in res) return Alert.alert("Delete failed", res.error);
          setReminders((prev) => prev.filter((x) => x.id !== r.id));
        },
      },
    ]);
  }

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={28} color="#735f55" />
        </Pressable>
        <Text style={styles.heading}>Reminders</Text>
        <Pressable onPress={() => setEditing("new")} hitSlop={12} style={styles.addBtn} accessibilityLabel="New reminder">
          <Ionicons name="add" size={28} color="#735f55" />
        </Pressable>
      </View>

      <View style={styles.filters}>
        {(
          [
            { id: "active", label: "Active" },
            { id: "all", label: "All" },
          ] as { id: StatusFilter; label: string }[]
        ).map((opt) => {
          const on = opt.id === statusFilter;
          return (
            <Pressable
              key={opt.id}
              onPress={() => setStatusFilter(opt.id)}
              style={[styles.pill, on && styles.pillOn]}
            >
              <Text style={[styles.pillText, on && styles.pillTextOn]}>{opt.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(r) => r.id}
          contentContainerStyle={styles.listBody}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          }
          ListEmptyComponent={
            <Text style={styles.empty}>
              {error
                ? error
                : statusFilter === "active"
                  ? 'No active reminders. Tap + to add one, or ask Janet: "remind me every morning at 8am to take my vitamins" or "a day before each flight, remind me to check in".'
                  : "No reminders yet."}
            </Text>
          }
          renderItem={({ item }) => (
            <ReminderRow
              reminder={item}
              onPress={() => setEditing(item)}
              onLongPress={() => openActions(item)}
            />
          )}
        />
      )}

      <ReminderFormModal
        visible={editing !== null}
        reminder={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => void load()}
      />
    </SafeAreaView>
  );
}

// ── Subcomponents ──────────────────────────────────────────────────────────

function ReminderRow({
  reminder,
  onPress,
  onLongPress,
}: {
  reminder: Reminder;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const status = reminder.status ?? "PENDING";
  const next = reminder.next ? new Date(reminder.next) : null;
  const targetLabel = reminder.to === "household" ? "Household" : reminder.to;

  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} style={styles.row}>
      <View style={styles.rowMain}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {reminder.name}
        </Text>
        <Text style={styles.rowMeta}>
          {reminder.when} · {targetLabel}
        </Text>
        {!!reminderSummary(reminder) && (
          <Text style={styles.rowWhat} numberOfLines={3}>
            {reminderSummary(reminder)}
          </Text>
        )}
        <Text style={styles.rowMeta}>
          Next: {formatNext(next, status)}
          {(reminder.channels ?? []).length ? ` · ${(reminder.channels ?? []).filter(Boolean).map((c) => CHANNEL_LABELS[c as ReminderChannel] ?? c).join(", ")}` : ""}
        </Text>
      </View>
      <View style={[styles.statusBadge, { backgroundColor: STATUS_COLORS[status] ?? "#888" }]}>
        <Text style={styles.statusText}>{status}</Text>
      </View>
    </Pressable>
  );
}

function formatNext(next: Date | null, status: string): string {
  if (status === "PAUSED") return "paused";
  if (status === "EXPIRED") return "—";
  if (status === "CANCELLED") return "—";
  if (!next) return "nothing coming";
  const now = new Date();
  const diffMin = Math.round((next.getTime() - now.getTime()) / 60_000);
  if (diffMin < -60) return next.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  if (diffMin < 0) return `${-diffMin}m ago (overdue)`;
  if (diffMin < 60) return `in ${diffMin}m`;
  if (diffMin < 24 * 60) {
    return next.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  return next.toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

// ── Styles ─────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f7f7f7" },

  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 12,
    gap: 4,
  },
  backBtn: { padding: 4 },
  heading: { fontSize: 28, fontWeight: "600", flex: 1 },
  addBtn: { padding: 4 },

  filters: {
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#ccc",
    backgroundColor: "#fff",
  },
  pillOn: { backgroundColor: "#735f55", borderColor: "#735f55" },
  pillText: { color: "#444", fontSize: 13 },
  pillTextOn: { color: "#fff" },

  listBody: { paddingHorizontal: 20, paddingBottom: 40 },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  empty: { color: "#888", padding: 24, textAlign: "center", fontSize: 14, lineHeight: 20 },

  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 14,
    backgroundColor: "#fff",
    borderRadius: 10,
    marginVertical: 3,
    gap: 12,
  },
  rowMain: { flex: 1 },
  rowTitle: { fontSize: 15, color: "#222", marginBottom: 2 },
  rowMeta: { fontSize: 12, color: "#888", marginTop: 1 },
  rowWhat: { fontSize: 13, color: "#555", marginTop: 2 },

  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  statusText: { color: "#fff", fontSize: 10, fontWeight: "600", letterSpacing: 0.5 },
});
