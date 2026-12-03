// The notes attached to one record (a task, event, trip, visit or
// provider): the phone's twin of the web's components/notes-section.tsx.
// Lists them through list_notes filtered by parentType + parentId (newest
// edit first), "Add note" opens NoteEditorSheet attached to the record
// (save_note with parentType / parentId), a tap edits one, and the trash
// icon deletes it. Only for a saved record: pass its id.
//
//   <LinkedNotesSection parentType="TRIP" parentId={trip.id} />

import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { callOp, type OpCallResult } from "../lib/ops";
import { getClient } from "../lib/amplify";
import { usePeople } from "../lib/use-people";
import { NoteEditorSheet, type EditableNote, type NoteParentType } from "./NoteEditorSheet";
import { notePreview, noteText } from "../../lib/note-search";
import { noteOwnerLabel } from "../../lib/note-owners";

type Note = Extract<OpCallResult<"list_notes">, { result: unknown }>["result"]["notes"][number];

const ACCENT = "#735f55";

export interface LinkedNotesSectionProps {
  parentType: NoteParentType;
  /** The saved record's id; nothing renders without one. */
  parentId: string | null | undefined;
  /** Heading; "Notes" by default. */
  title?: string;
}

export function LinkedNotesSection({ parentType, parentId, title = "Notes" }: LinkedNotesSectionProps) {
  const { people } = usePeople();
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditableNote | null>(null);

  const load = useCallback(async () => {
    if (!parentId) return setNotes([]);
    const res = await callOp("list_notes", { parentType, parentId, limit: 200 });
    if ("error" in res) return setError(res.error);
    setError(null);
    setNotes(res.result.notes);
  }, [parentType, parentId]);

  useEffect(() => {
    void load();
  }, [load]);

  function confirmDelete(n: Note) {
    Alert.alert("Delete this note?", n.title ?? undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const r = await getClient().models.homeNote.delete({ id: n.id });
          if (r.errors?.length) return Alert.alert("Couldn't delete", r.errors[0].message);
          setNotes((prev) => (prev ?? []).filter((x) => x.id !== n.id));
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
          {notes?.length ? ` (${notes.length})` : ""}
        </Text>
        <Pressable onPress={() => setEditing({ parentType, parentId })} hitSlop={8} style={({ pressed }) => [styles.addBtn, pressed && styles.pressed]}>
          <Ionicons name="add" size={14} color={ACCENT} />
          <Text style={styles.addText}>Add note</Text>
        </Pressable>
      </View>

      {notes === null && !error ? (
        <ActivityIndicator style={{ alignSelf: "flex-start" }} />
      ) : error ? (
        <Text style={styles.muted}>{error}</Text>
      ) : notes?.length === 0 ? (
        <Text style={styles.muted}>No notes yet.</Text>
      ) : (
        (notes ?? []).map((n) => {
          const page = n.format === "page";
          const preview = page ? `Interactive page · ${notePreview(noteText(n), 100)}` : notePreview(n.content);
          return (
            <Pressable key={n.id} onPress={() => setEditing({ id: n.id, title: n.title, content: n.content, ownerPersonIds: n.ownerPersonIds, format: n.format })} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
              <View style={{ flex: 1, gap: 2 }}>
                {!!n.title?.trim() && (
                  <Text style={styles.name} numberOfLines={1}>
                    {n.title}
                  </Text>
                )}
                <Text style={styles.preview} numberOfLines={3}>
                  {preview || "(empty)"}
                </Text>
                <Text style={styles.muted}>{noteOwnerLabel(n, people)}</Text>
              </View>
              <Pressable onPress={() => confirmDelete(n)} hitSlop={8} accessibilityLabel="Delete note">
                <Ionicons name="trash-outline" size={18} color="#c44" />
              </Pressable>
            </Pressable>
          );
        })
      )}

      {editing && (
        <NoteEditorSheet
          note={editing}
          people={people}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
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
  name: { fontSize: 15, color: "#222", fontWeight: "500" },
  preview: { fontSize: 13, color: "#555" },
});
