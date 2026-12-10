// Notes on the phone: the web's /notes as a list. Search (same matching as
// the web and Janet: lib/note-search.ts), a person filter (their notes plus
// the household's: lib/note-owners.ts), and each note rendered (markdown,
// or a page note running read-only) up to half the screen, with "Show more"
// to see all of it; a search shows the matching snippet instead. Tap the
// title to open it, + to write one. Reads through list_notes.

import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { callOp, type OpCallResult } from "../../../../lib/ops";
import { usePeople } from "../../../../lib/use-people";
import { Chip, FinanceHeader, HeaderButton, fs } from "../../../../components/finance/ui";
import { NoteEditorSheet } from "../../../../components/NoteEditorSheet";
import { Markdown } from "../../../../components/Markdown";
import { NotePageView } from "../../../../components/NotePageView";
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
    const r = await callOp("list_notes", { limit: 200, withPageState: true });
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
      <FinanceHeader title="Artifacts" right={<HeaderButton icon="add" onPress={() => setCreating(true)} />} />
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
            <View key={n.id} style={fs.card}>
              <Pressable onPress={() => router.push(`/more/notes/${n.id}` as any)} style={({ pressed }) => [{ flexDirection: "row", alignItems: "center", gap: 6 }, pressed && fs.pressed]}>
                <Text style={[fs.cardTitle, { flex: 1 }]} numberOfLines={1}>
                  {n.title?.trim() || notePreview(noteText(n), 60) || "(empty)"}
                </Text>
                <Ionicons name="open-outline" size={16} color="#aaa" />
              </Pressable>
              {query.trim() ? (
                <Text style={fs.text} numberOfLines={3}>
                  {noteSnippet(n, query) || notePreview(noteText(n), 160)}
                </Text>
              ) : (
                <NotePreview note={n} />
              )}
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
            </View>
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

/**
 * A note as it reads, cut at half the screen: markdown rendered, a page note
 * running read-only (its saved state, nothing saved back). "Show more"
 * opens it to full length (a page to most of the screen).
 */
function NotePreview({ note }: { note: Note }) {
  const { height } = useWindowDimensions();
  const cap = Math.round(height / 2);
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(0);
  const isPage = note.format === "page";
  const overflows = isPage || full > cap;
  return (
    <View>
      {isPage ? (
        <View style={{ height: open ? Math.round(height * 0.8) : cap, borderRadius: 8, overflow: "hidden", borderWidth: 1, borderColor: "#eee" }}>
          <NotePageView noteId={note.id} html={note.content ?? ""} pageState={(note as { pageState?: unknown }).pageState ?? null} readOnly />
        </View>
      ) : (
        <View style={{ maxHeight: open ? undefined : cap, overflow: "hidden" }}>
          <View onLayout={(e) => setFull(e.nativeEvent.layout.height)}>
            <Markdown content={note.content} textStyle={{ fontSize: 15, color: "#222" }} />
          </View>
        </View>
      )}
      {overflows && (
        <Pressable onPress={() => setOpen(!open)} hitSlop={8} style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, paddingTop: 8 }}>
          <Text style={{ color: "#735f55", fontWeight: "500" }}>{open ? "Show less" : "Show more"}</Text>
          <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color="#735f55" />
        </Pressable>
      )}
    </View>
  );
}
