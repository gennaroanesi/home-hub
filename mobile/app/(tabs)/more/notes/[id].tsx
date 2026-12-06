// One note on the phone: rendered markdown, whose it is and what it's
// attached to; edit (NoteEditorSheet → save_note) or delete.

import { useCallback, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useBack } from "../../../../lib/tab-home";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp, type OpCallResult } from "../../../../lib/ops";
import { getClient } from "../../../../lib/amplify";
import { usePeople } from "../../../../lib/use-people";
import { FinanceHeader, HeaderButton, fs } from "../../../../components/finance/ui";
import { Markdown } from "../../../../components/Markdown";
import { NoteEditorSheet } from "../../../../components/NoteEditorSheet";
import { NotePageView } from "../../../../components/NotePageView";
import { noteOwnerLabel } from "../../../../../lib/note-owners";
import { fmtDate } from "../../../../../lib/finance/dates";

type Note = Extract<OpCallResult<"list_notes">, { result: unknown }>["result"]["notes"][number];

const PARENT_LABELS: Record<string, string> = { TASK: "a task", EVENT: "an event", TRIP: "a trip", VISIT: "a visit", PROVIDER: "a provider" };

export default function NoteScreen() {
  // Back: the screen under this one, or /more/notes when opened from outside (lib/tab-home.ts).
  const leave = useBack("/more/notes");
  const { id } = useLocalSearchParams<{ id: string }>();
  const { people } = usePeople();
  const [note, setNote] = useState<Note | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    const r = await callOp("list_notes", { noteId: id });
    setNote("error" in r ? null : (r.result.notes[0] ?? null));
  }, [id]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  function remove() {
    if (!note) return;
    Alert.alert("Delete this note?", note.title ?? undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const r = await getClient().models.homeNote.delete({ id: note.id });
          if (r.errors?.length) return Alert.alert("Couldn't delete", r.errors[0].message);
          leave();
        },
      },
    ]);
  }

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <FinanceHeader
        title={note?.title?.trim() || "Note"}
        right={
          note ? (
            <View style={{ flexDirection: "row" }}>
              <HeaderButton icon="create-outline" onPress={() => setEditing(true)} />
              <HeaderButton icon="trash-outline" onPress={remove} />
            </View>
          ) : undefined
        }
      />
      {note === undefined ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : note === null ? (
        <Text style={fs.empty}>This note isn't here anymore.</Text>
      ) : note.format === "page" ? (
        // An interactive page fills the screen.
        <View style={{ flex: 1, paddingHorizontal: 12, paddingBottom: 12 }}>
          <NotePageView key={note.updatedAt ?? note.id} noteId={note.id} html={note.content} pageState={note.pageState ?? null} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={fs.body}>
          <View style={[fs.chipRow, { alignItems: "center" }]}>
            <View style={fs.pill}>
              <Text style={fs.pillText}>{noteOwnerLabel(note, people)}</Text>
            </View>
            {note.parentType && <Text style={fs.muted}>On {PARENT_LABELS[note.parentType] ?? note.parentType.toLowerCase()}</Text>}
            {note.updatedAt && <Text style={fs.muted}>Edited {fmtDate(note.updatedAt.slice(0, 10), { month: "short", day: "numeric", year: "numeric" })}</Text>}
          </View>
          <View style={fs.card}>
            <Markdown content={note.content} textStyle={{ fontSize: 15, color: "#222" }} />
          </View>
        </ScrollView>
      )}
      {editing && note && (
        <NoteEditorSheet
          note={note}
          people={people}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void load();
          }}
        />
      )}
    </SafeAreaView>
  );
}
