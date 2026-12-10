// The phone's note editor: title, whose (household or people), markdown
// body. Saves through save_note (lib/ops/notes.ts), like the web's
// NoteEditor, so the duplicate-title check and owner rules are the same.
// A new note with parentType + parentId is attached to that record (a task,
// event, trip…: LinkedNotesSection).

import { useState } from "react";
import { Alert, StyleSheet, Text, TextInput, View } from "react-native";

import { callOp } from "../lib/ops";
import { Chip, fs } from "./finance/ui";
import { Field, FormSheet, Input } from "./finance/form";

const NOTE_PARENT_TYPES = ["TASK", "EVENT", "TRIP", "VISIT", "PROVIDER"] as const;
export type NoteParentType = (typeof NOTE_PARENT_TYPES)[number];
const isParentType = (t: string | null | undefined): t is NoteParentType => (NOTE_PARENT_TYPES as readonly string[]).includes(t ?? "");
export type EditableNote = {
  id?: string;
  title?: string | null;
  content?: string;
  ownerPersonIds?: string[];
  format?: string | null;
  /** New notes only: the record it's attached to (a note's parent can't change). */
  parentType?: NoteParentType | string | null;
  parentId?: string | null;
};

export function NoteEditorSheet({
  note,
  people,
  onClose,
  onSaved,
}: {
  note: EditableNote;
  people: Array<{ id: string; name: string }>;
  onClose: () => void;
  onSaved: (noteId: string) => void;
}) {
  const [title, setTitle] = useState(note.title ?? "");
  const [content, setContent] = useState(note.content ?? "");
  const isPage = note.format === "page";
  const [owners, setOwners] = useState<string[]>(note.ownerPersonIds ?? []);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!isPage && !content.trim()) return Alert.alert("A note can't be empty");
    setBusy(true);
    const r = note.id
      ? await callOp("save_note", { noteId: note.id, title: title.trim() || null, ...(isPage ? {} : { content }), ownerPersonIds: owners })
      : await callOp("save_note", {
          title: title.trim() || null,
          content,
          ownerPersonIds: owners,
          ...(isParentType(note.parentType) && note.parentId ? { parentType: note.parentType, parentId: note.parentId } : {}),
        });
    setBusy(false);
    if ("error" in r) return Alert.alert("Couldn't save", r.error);
    onSaved(r.result.note.id);
  }

  const toggle = (id: string) => setOwners(owners.includes(id) ? owners.filter((x) => x !== id) : [...owners, id]);
  return (
    <FormSheet visible title={note.id ? "Edit artifact" : "New artifact"} onClose={onClose} onSave={() => void save()} busy={busy} canSave={isPage || !!content.trim()}>
      <Field label="Title (optional)">
        <Input value={title} onChangeText={setTitle} placeholder="WiFi password, packing list, …" autoFocus={!note.id} />
      </Field>
      <Field label="Whose">
        <View style={fs.chipRow}>
          <Chip label="Household" on={owners.length === 0} onPress={() => setOwners([])} />
          {people.map((p) => (
            <Chip key={p.id} label={p.name} on={owners.includes(p.id)} onPress={() => toggle(p.id)} />
          ))}
        </View>
      </Field>
      {isPage ? (
        <Text style={fs.muted}>This note is an interactive page: change its content on the web, or ask Janet to update it.</Text>
      ) : (
      <Field label="Text" hint="Markdown: # heading, - list, - [ ] checkbox, **bold**">
        <TextInput
          value={content}
          onChangeText={setContent}
          multiline
          placeholder="Write it down…"
          placeholderTextColor="#aaa"
          textAlignVertical="top"
          autoFocus={!!note.id}
          style={styles.body}
        />
      </Field>
      )}
      <Text style={fs.muted}>{owners.length ? "Shows for the people picked." : "Shows for everyone in the household."}</Text>
    </FormSheet>
  );
}

const styles = StyleSheet.create({
  body: { minHeight: 280, borderWidth: 1, borderColor: "#e5e5e5", borderRadius: 8, padding: 10, fontSize: 15, color: "#222", backgroundColor: "#fff" },
});
