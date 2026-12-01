// Notes on the phone: the web's /notes as a list. Search (same matching as
// the web and Janet: lib/note-search.ts), a person filter (their notes plus
// the household's: lib/note-owners.ts), and a preview of each; tap one to
// read it, + to write one. Reads through list_notes.

import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp, type OpCallResult } from "../../../../lib/ops";
import { usePeople } from "../../../../lib/use-people";
import { Chip, FinanceHeader, HeaderButton, fs } from "../../../../components/finance/ui";
import { NoteEditorSheet } from "../../../../components/NoteEditorSheet";
import { notePreview, noteSnippet, noteText, searchNotes } from "../../../../../lib/note-search";
import { noteOwnerLabel, noteVisibleTo } from "../../../../../lib/note-owners";
import { fmtDate } from "../../../../../lib/finance/dates";

type Note = Extract<OpCallResult<"list_notes">, { result: unknown }>["result"]["notes"][number];

const PARENT_LABELS: Record<string, string> = { TASK: "Task", EVENT: "Event", TRIP: "Trip", VISIT: "Visit", PROVIDER: "Provider" };

export default function NotesList() {
  const { people } = usePeople();
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState("");
  const [personId, setPersonId] = useState("all");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    const r = await callOp("list_notes", { limit: 200 });
    if ("error" in r) return setError(r.error);
    setError(null);
    setNotes(r.result.notes);
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const shown = useMemo(() => searchNotes((notes ?? []).filter((n) => noteVisibleTo(n, personId)), query), [notes, personId, query]);

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <FinanceHeader title="Notes" right={<HeaderButton icon="add" onPress={() => setCreating(true)} />} />
      <View style={{ paddingHorizontal: 16, gap: 8, paddingBottom: 8 }}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search notes"
          placeholderTextColor="#999"
          autoCorrect={false}
          clearButtonMode="while-editing"
          style={{ borderWidth: 1, borderColor: "#e5e5e5", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 15, backgroundColor: "#fff" }}
        />
        {people.length > 1 && (
          <View style={fs.chipRow}>
            <Chip label="Everyone" on={personId === "all"} onPress={() => setPersonId("all")} />
            {people.map((p) => (
              <Chip key={p.id} label={p.name} on={personId === p.id} onPress={() => setPersonId(p.id)} />
            ))}
          </View>
        )}
      </View>
      {notes == null && !error ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={fs.body}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
            />
          }
        >
          {error && <Text style={[fs.text, fs.danger]}>{error}</Text>}
          {shown.length === 0 && <Text style={fs.empty}>{notes?.length ? "No notes match." : "No notes yet. Tap + to write one."}</Text>}
          {shown.map((n) => (
            <Pressable key={n.id} onPress={() => router.push(`/more/notes/${n.id}` as any)} style={({ pressed }) => [fs.card, pressed && fs.pressed]}>
              <Text style={[fs.cardTitle]} numberOfLines={1}>
                {n.title?.trim() || notePreview(noteText(n), 60) || "(empty)"}
              </Text>
              <Text style={fs.text} numberOfLines={3}>
                {(query.trim() && noteSnippet(n, query)) || (n.format === "page" ? `Interactive page · ${notePreview(noteText(n), 100)}` : notePreview(n.content))}
              </Text>
              <View style={[fs.chipRow, { alignItems: "center" }]}>
                <View style={fs.pill}>
                  <Text style={fs.pillText}>{noteOwnerLabel(n, people)}</Text>
                </View>
                {n.parentType && (
                  <View style={fs.pill}>
                    <Text style={fs.pillText}>{PARENT_LABELS[n.parentType] ?? n.parentType} note</Text>
                  </View>
                )}
                {n.updatedAt && <Text style={fs.muted}>{fmtDate(n.updatedAt.slice(0, 10))}</Text>}
              </View>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {creating && (
        <NoteEditorSheet
          note={{}}
          people={people}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            void load();
            router.push(`/more/notes/${id}` as any);
          }}
        />
      )}
    </SafeAreaView>
  );
}
