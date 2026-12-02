// The phone's shared "Notes" field for any object's `notes` text (same idea
// as the web's components/notes-field.tsx): markdown typed in a multi-line
// box, shown with <NotesText>.

import { TextInput } from "react-native";

import { Field } from "./finance/form";
import { Markdown } from "./Markdown";

export const NOTES_HINT = "Markdown: **bold**, - lists, - [ ] to-dos";

export function NotesField({ value, onChange, label = "Notes", placeholder }: { value: string; onChange: (v: string) => void; label?: string; placeholder?: string }) {
  return (
    <Field label={label} hint={NOTES_HINT}>
      <TextInput
        value={value}
        onChangeText={onChange}
        multiline
        placeholder={placeholder ?? "Anything worth remembering"}
        placeholderTextColor="#aaa"
        textAlignVertical="top"
        style={{ minHeight: 72, maxHeight: 220, fontSize: 15, color: "#222", padding: 10, borderRadius: 10, backgroundColor: "#fff", borderWidth: 1, borderColor: "#e5e5e5" }}
      />
    </Field>
  );
}

/** A `notes` field shown as markdown, small; nothing when empty. */
export function NotesText({ content }: { content: string | null | undefined }) {
  if (!content?.trim()) return null;
  return <Markdown content={content} textStyle={{ fontSize: 13, lineHeight: 18, color: "#666" }} style={{ gap: 3 }} />;
}
