// Create / edit / delete a homeTask. `task` prop in => edit mode;
// null => create mode. `onSaved` fires after a successful write so
// the parent list can refresh.
//
// An existing task also shows its attachments, reminders (RemindersSection,
// new ones pre-filled by buildReminderDefaultsForTask like the web) and
// linked notes (LinkedNotesSection). Deleting a task deletes its reminders
// and notes too (lib/reminder-parent.ts, lib/note-parent.ts, as the web's
// Tasks page does); completing a one-off task pauses its reminders, like the
// web's lib/task-actions.ts.
//
// Due date now uses the native iOS datetime picker (date+time) to
// match the web's <input type="datetime-local">. Tap the date row
// to expand the picker; the "x" pill clears the value.

import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import DateTimePicker from "@react-native-community/datetimepicker";

import { getClient } from "../lib/amplify";
import { resolveCurrentPerson } from "../lib/current-person";
import { RECURRENCE_PRESETS } from "../lib/recurrence";
import { type Person, useAllPeople } from "../lib/use-people";
import { choresAssignable } from "../../lib/person-features";
import { PeoplePicker } from "./PeoplePicker";
import type { Schema } from "../../amplify/data/resource";
import { AttachmentSection } from "./AttachmentSection";
import { RemindersSection } from "./RemindersSection";
import { LinkedNotesSection } from "./LinkedNotesSection";
import { buildReminderDefaultsForTask } from "../../lib/reminder-defaults";
import { cascadeDeleteRemindersFor, pauseRemindersFor } from "../../lib/reminder-parent";
import { cascadeDeleteNotesFor } from "../../lib/note-parent";

const RESCHEDULE = /* GraphQL */ `
  mutation Reschedule($taskId: ID!, $scheduledFor: AWSDateTime) {
    taskOccurrenceAction(action: "RESCHEDULE", taskId: $taskId, scheduledFor: $scheduledFor) {
      ok
      message
    }
  }
`;

type Task = Schema["homeTask"]["type"];

interface Props {
  visible: boolean;
  task: Task | null; // null = create
  /** Fallback while every person (contacts too) loads; the picker offers all of them, like the web. */
  people?: Person[];
  onClose: () => void;
  /**
   * Fires after a successful write. The optional `toast` lets the parent
   * surface a confirmation message — passed because the modal closes on
   * success and the user might otherwise not know what happened.
   */
  onSaved: (info?: { toast?: string }) => void;
}

function formatDueLabel(d: Date): string {
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function TaskFormModal({ visible, task, people, onClose, onSaved }: Props) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assignedIds, setAssignedIds] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState<Date | null>(null);
  const [showDuePicker, setShowDuePicker] = useState(false);
  const [recurrence, setRecurrence] = useState<string>(""); // empty = none
  const [busy, setBusy] = useState(false);
  const { people: allPeople } = useAllPeople();
  // Household members without Chores (a baby) can't be handed a task.
  const pickable = choresAssignable(allPeople.length ? allPeople : people ?? []);

  // Reset form when the modal opens. Avoids stale state leaking across
  // create-then-edit cycles.
  useEffect(() => {
    if (!visible) return;
    if (task) {
      setTitle(task.title);
      setDescription(task.description ?? "");
      setAssignedIds(
        (task.assignedPersonIds ?? []).filter((id): id is string => !!id)
      );
      setDueDate(task.dueDate ? new Date(task.dueDate) : null);
      setRecurrence(task.recurrence ?? "");
    } else {
      setTitle("");
      setDescription("");
      setAssignedIds([]);
      setDueDate(null);
      setRecurrence("");
    }
    setShowDuePicker(false);
  }, [visible, task]);

  async function save() {
    if (!title.trim()) {
      Alert.alert("Title required");
      return;
    }
    setBusy(true);
    try {
      const client = getClient();
      const payload = {
        title: title.trim(),
        description: description.trim() || null,
        assignedPersonIds: assignedIds.length > 0 ? assignedIds : null,
        dueDate: dueDate ? dueDate.toISOString() : null,
        recurrence: recurrence || null,
      };
      if (task) {
        const { errors } = await client.models.homeTask.update({
          id: task.id,
          ...payload,
        });
        if (errors?.length) throw new Error(errors[0].message);
        // Recurring task moved: move its open occurrence too, or the
        // home screen and the tasks list / week planner disagree.
        const moved = payload.dueDate && (!task.dueDate || new Date(task.dueDate).getTime() !== new Date(payload.dueDate).getTime());
        if (payload.recurrence && moved) {
          // Raw GraphQL: builds with an older bundled amplify_outputs.json
          // don't know the scheduledFor argument and would drop it.
          const r: any = await client.graphql({ query: RESCHEDULE, variables: { taskId: task.id, scheduledFor: payload.dueDate } });
          const result = r.data?.taskOccurrenceAction;
          if (r.errors?.length) throw new Error(r.errors[0].message);
          if (result && !result.ok) throw new Error(result.message ?? "rescheduling failed");
        }
      } else {
        const { errors } = await client.models.homeTask.create({
          ...payload,
          isCompleted: false,
          createdBy: "mobile",
        });
        if (errors?.length) throw new Error(errors[0].message);
      }
      onSaved({ toast: task ? "Task updated" : "Task created" });
      onClose();
    } catch (err: any) {
      Alert.alert("Save failed", err?.message ?? String(err));
    } finally {
      setBusy(false);
    }
  }

  async function markComplete() {
    if (!task) return;
    setBusy(true);
    try {
      const client = getClient();
      if (task.recurrence) {
        const { person } = await resolveCurrentPerson();
        const { data: result, errors } =
          await client.mutations.taskOccurrenceAction({
            action: "COMPLETE",
            taskId: task.id,
            byPersonId: person?.id ?? null,
          });
        if (errors?.length) throw new Error(errors[0].message);
        if (result && !result.ok) {
          throw new Error(result.message ?? "rejected");
        }
        onSaved({ toast: "Marked done · next cycle scheduled" });
      } else {
        const { errors } = await client.models.homeTask.update({
          id: task.id,
          isCompleted: true,
          completedAt: new Date().toISOString(),
        });
        if (errors?.length) throw new Error(errors[0].message);
        await pauseRemindersFor(client, task.id);
        onSaved({ toast: "Task completed" });
      }
      onClose();
    } catch (err: any) {
      Alert.alert("Update failed", err?.message ?? String(err));
    } finally {
      setBusy(false);
    }
  }

  function confirmSkip() {
    if (!task) return;
    Alert.alert(
      "Skip this occurrence?",
      "The next occurrence will be scheduled normally.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Skip",
          onPress: async () => {
            setBusy(true);
            try {
              const client = getClient();
              const { person } = await resolveCurrentPerson();
              const { data: result, errors } =
                await client.mutations.taskOccurrenceAction({
                  action: "SKIP",
                  taskId: task.id,
                  byPersonId: person?.id ?? null,
                });
              if (errors?.length) throw new Error(errors[0].message);
              if (result && !result.ok) {
                throw new Error(result.message ?? "rejected");
              }
              onSaved({ toast: "Occurrence skipped · next cycle scheduled" });
              onClose();
            } catch (err: any) {
              Alert.alert("Skip failed", err?.message ?? String(err));
            } finally {
              setBusy(false);
            }
          },
        },
      ]
    );
  }

  async function confirmDelete() {
    if (!task) return;
    Alert.alert("Delete task?", `"${task.title}" will be removed.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          setBusy(true);
          try {
            const client = getClient();
            // Its reminders and notes go with it (web parity: pages/tasks.tsx).
            await cascadeDeleteRemindersFor(client, task.id);
            await cascadeDeleteNotesFor(client, task.id);
            const { errors } = await client.models.homeTask.delete({ id: task.id });
            if (errors?.length) throw new Error(errors[0].message);
            onSaved({ toast: "Task deleted" });
            onClose();
          } catch (err: any) {
            Alert.alert("Delete failed", err?.message ?? String(err));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet">
      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.header}>
          <Pressable onPress={onClose} disabled={busy}>
            <Text style={styles.cancel}>Cancel</Text>
          </Pressable>
          <Text style={styles.headerTitle}>{task ? "Edit task" : "New task"}</Text>
          <Pressable onPress={save} disabled={busy}>
            {busy ? (
              <ActivityIndicator />
            ) : (
              <Text style={[styles.save, !title.trim() && styles.disabled]}>Save</Text>
            )}
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.label}>Title</Text>
          <TextInput
            style={styles.input}
            value={title}
            onChangeText={setTitle}
            placeholder="Water plants"
            placeholderTextColor="#888"
            editable={!busy}
            autoFocus={!task}
          />

          <Text style={styles.label}>Description</Text>
          <TextInput
            style={[styles.input, styles.multiline]}
            value={description}
            onChangeText={setDescription}
            placeholder="Optional"
            placeholderTextColor="#888"
            multiline
            editable={!busy}
          />

          <Text style={styles.label}>Assigned to</Text>
          <PeoplePicker
            people={pickable}
            selectedIds={assignedIds}
            onChange={setAssignedIds}
            placeholder="Household"
            title="Assigned to"
            disabled={busy}
          />
          <Text style={styles.muted}>None selected = household task</Text>

          <Text style={styles.label}>Due date</Text>
          <Pressable
            onPress={() => setShowDuePicker((v) => !v)}
            style={styles.dateBtn}
            disabled={busy}
          >
            <Text style={[styles.dateBtnText, !dueDate && styles.dateBtnPlaceholder]}>
              {dueDate ? formatDueLabel(dueDate) : "Pick a date and time"}
            </Text>
            {dueDate && (
              <Pressable
                onPress={() => {
                  setDueDate(null);
                  setShowDuePicker(false);
                }}
                hitSlop={8}
                disabled={busy}
              >
                <Ionicons name="close-circle" size={20} color="#bbb" />
              </Pressable>
            )}
          </Pressable>
          {showDuePicker && (
            <View style={styles.spinnerCard}>
              <DateTimePicker
                value={dueDate ?? defaultDueSeed()}
                mode="datetime"
                display="spinner"
                themeVariant="light"
                onChange={(_, picked) => {
                  if (picked) setDueDate(picked);
                }}
              />
            </View>
          )}

          <Text style={styles.label}>Recurrence</Text>
          <View style={styles.chipRow}>
            <Pressable
              onPress={() => setRecurrence("")}
              style={[styles.chip, !recurrence && styles.chipOn]}
              disabled={busy}
            >
              <Text style={[styles.chipText, !recurrence && styles.chipTextOn]}>
                None
              </Text>
            </Pressable>
            {RECURRENCE_PRESETS.map((p) => {
              const on = recurrence === p.value;
              return (
                <Pressable
                  key={p.value}
                  onPress={() => setRecurrence(p.value)}
                  style={[styles.chip, on && styles.chipOn]}
                  disabled={busy}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>
                    {p.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {recurrence &&
            !RECURRENCE_PRESETS.some((p) => p.value === recurrence) && (
              <Text style={styles.muted}>
                Custom rule (edit on web): {recurrence}
              </Text>
            )}

          {task && !task.isCompleted && (
            <Pressable
              onPress={markComplete}
              style={({ pressed }) => [styles.complete, pressed && styles.deletePressed]}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <View style={styles.completeRow}>
                  <Ionicons name="checkmark-circle" size={18} color="#fff" />
                  <Text style={styles.completeText}>Mark complete</Text>
                </View>
              )}
            </Pressable>
          )}

          {task && task.recurrence && !task.isCompleted && (
            <Pressable
              onPress={confirmSkip}
              style={({ pressed }) => [styles.skip, pressed && styles.deletePressed]}
              disabled={busy}
            >
              <Text style={styles.skipText}>Skip this occurrence</Text>
            </Pressable>
          )}

          {task && (
            <>
              <Text style={styles.label}>Attachments</Text>
              <AttachmentSection parentType="TASK" parentId={task.id} />
              <RemindersSection
                parentType="TASK"
                parentId={task.id}
                defaults={buildReminderDefaultsForTask({
                  title: title.trim() || task.title,
                  dueDate: dueDate ? dueDate.toISOString() : task.dueDate,
                  assignedPersonIds: assignedIds,
                })}
              />
              <LinkedNotesSection parentType="TASK" parentId={task.id} />
            </>
          )}

          {task && (
            <Pressable
              onPress={confirmDelete}
              style={({ pressed }) => [styles.delete, pressed && styles.deletePressed]}
              disabled={busy}
            >
              <Text style={styles.deleteText}>Delete task</Text>
            </Pressable>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Default seed when opening the picker for the first time —
 *  today at 9am local time. Avoids the picker landing on midnight. */
function defaultDueSeed(): Date {
  const d = new Date();
  d.setHours(9, 0, 0, 0);
  return d;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f7f7f7" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#ddd",
    backgroundColor: "#fff",
  },
  headerTitle: { fontSize: 16, fontWeight: "600" },
  cancel: { color: "#888", fontSize: 15 },
  save: { color: "#735f55", fontWeight: "600", fontSize: 15 },
  disabled: { opacity: 0.4 },

  body: { padding: 20, gap: 8, paddingBottom: 120 },
  label: {
    fontSize: 12,
    fontWeight: "600",
    color: "#888",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginTop: 12,
  },
  input: {
    backgroundColor: "#fff",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#ddd",
  },
  multiline: { minHeight: 80, textAlignVertical: "top" },
  muted: { color: "#888", fontSize: 12, marginTop: 4 },

  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#ccc",
    backgroundColor: "#fff",
  },
  chipOn: { backgroundColor: "#735f55", borderColor: "#735f55" },
  chipText: { color: "#444", fontSize: 13 },
  chipTextOn: { color: "#fff" },

  dateBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: "#fff",
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#ddd",
  },
  dateBtnText: { fontSize: 15, color: "#222" },
  dateBtnPlaceholder: { color: "#888" },
  spinnerCard: {
    backgroundColor: "#fff",
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#ddd",
    marginTop: 6,
    paddingVertical: 4,
  },

  complete: {
    marginTop: 32,
    paddingVertical: 14,
    alignItems: "center",
    backgroundColor: "#4e5e53",
    borderRadius: 10,
  },
  completeRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  completeText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  skip: { marginTop: 8, paddingVertical: 14, alignItems: "center" },
  skipText: { color: "#735f55", fontSize: 15, fontWeight: "500" },
  delete: { marginTop: 8, paddingVertical: 14, alignItems: "center" },
  deletePressed: { opacity: 0.5 },
  deleteText: { color: "#c44", fontSize: 15, fontWeight: "500" },
});
