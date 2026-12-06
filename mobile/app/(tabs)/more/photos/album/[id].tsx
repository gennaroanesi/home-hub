// One album, the native twin of /albums/[id]: its photos newest first (with
// a person filter), upload into it, view full screen, Select to remove
// photos from the album or delete them, and Edit (name, description, the
// trips that show it) or delete the album (its photos stay, unfiled).

import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useBack } from "../../../../../lib/tab-home";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../../../lib/amplify";
import { pickAndUploadPhotos } from "../../../../../lib/photos-upload";
import { ScreenHeader } from "../../../../../components/ScreenHeader";
import { HeaderButton, fs, ACCENT, DANGER } from "../../../../../components/finance/ui";
import { OptionSheet } from "../../../../../components/wardrobe/shared";
import { formStyles } from "../../../../../components/person-form-styles";
import { useChipSearch } from "../../../../../components/ChipSearch";
import { PhotoGrid, photoToolbarStyle } from "../../../../../components/photos/PhotoGrid";
import { PhotoViewer } from "../../../../../components/photos/PhotoViewer";
import { choosePhotoSource, confirmDeletePhotos, usePhotoLibrary, type Album } from "../../../../../components/photos/usePhotoLibrary";
import { listAllPages } from "../../../../../../lib/list-all";
import { filterPhotos, photoCountLabel } from "../../../../../../lib/photos";
import type { Schema } from "../../../../../../amplify/data/resource";

type Trip = Schema["homeTrip"]["type"];

export default function AlbumScreen() {
  // Back: the screen under this one, or /more/photos when opened from outside (lib/tab-home.ts).
  const leave = useBack("/more/photos");
  const { id, person } = useLocalSearchParams<{ id: string; person?: string }>();
  const personId = person || "";
  const lib = usePhotoLibrary();
  const album = lib.albums.find((a) => a.id === id) ?? null;
  const [refreshing, setRefreshing] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewing, setViewing] = useState<number | null>(null);
  const [personSheet, setPersonSheet] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);

  const shown = useMemo(
    () => filterPhotos(lib.photos, { albumId: id, personId }, { albumsByPhoto: lib.byPhoto, photosByPerson: lib.byPerson }),
    [lib.photos, lib.byPhoto, lib.byPerson, id, personId],
  );
  const personName = lib.people.find((p) => p.id === personId)?.name;

  function endSelecting() {
    setSelecting(false);
    setSelected(new Set());
  }

  function upload() {
    choosePhotoSource(async (source) => {
      const n = await pickAndUploadPhotos(source, { albumId: id, onProgress: (done, total) => setUploading(`Uploading ${Math.min(done + 1, total)} of ${total}…`) });
      setUploading(null);
      if (n) await lib.load();
    });
  }

  function deleteAlbum() {
    if (!album) return;
    Alert.alert(`Delete album "${album.name}"?`, "Its photos aren't deleted; they become unfiled.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const client = getClient();
          for (const j of lib.joins.filter((x) => x.albumId === album.id)) await client.models.homeAlbumPhoto.delete({ id: j.id });
          await client.models.homeAlbum.delete({ id: album.id });
          leave();
        },
      },
    ]);
  }

  if (lib.loading) {
    return (
      <SafeAreaView style={fs.screen} edges={["top"]}>
        <ScreenHeader title="Album" />
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      </SafeAreaView>
    );
  }
  if (!album) {
    return (
      <SafeAreaView style={fs.screen} edges={["top"]}>
        <ScreenHeader title="Album not found" />
      </SafeAreaView>
    );
  }

  const header = (
    <View style={{ paddingHorizontal: 16, paddingBottom: 8, gap: 6 }}>
      {!!album.description && <Text style={fs.text}>{album.description}</Text>}
      <View style={[fs.chipRow, { alignItems: "center" }]}>
        {lib.people.length > 0 && (
          <Pressable onPress={() => setPersonSheet(true)} style={[fs.chip, { flexDirection: "row", gap: 4, alignItems: "center" }, !!personId && { backgroundColor: ACCENT, borderColor: ACCENT }]}>
            <Ionicons name="person-outline" size={14} color={personId ? "#fff" : "#666"} />
            <Text style={[fs.chipText, !!personId && fs.chipTextOn]}>{personName ?? "Anyone"}</Text>
          </Pressable>
        )}
        <Text style={fs.muted}>{uploading ?? photoCountLabel(shown.length)}</Text>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader
        title={album.name}
        right={
          <View style={{ flexDirection: "row" }}>
            <HeaderButton icon="cloud-upload-outline" onPress={upload} busy={!!uploading} />
            <HeaderButton icon="create-outline" onPress={() => setEditOpen(true)} />
            <Pressable onPress={() => (selecting ? endSelecting() : setSelecting(true))} hitSlop={8} style={{ justifyContent: "center", paddingHorizontal: 6 }}>
              <Text style={fs.link}>{selecting ? "Cancel" : "Select"}</Text>
            </Pressable>
          </View>
        }
      />
      <PhotoGrid
        photos={shown}
        selecting={selecting}
        selected={selected}
        header={header}
        empty="No photos in this album yet."
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await lib.load();
              setRefreshing(false);
            }}
          />
        }
        onPress={(p, i) => {
          if (!selecting) return setViewing(i);
          setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(p.id)) next.delete(p.id);
            else next.add(p.id);
            return next;
          });
        }}
      />
      {selecting && (
        <View style={photoToolbarStyle}>
          <Pressable onPress={() => setSelected(new Set(shown.map((p) => p.id)))} hitSlop={6}>
            <Text style={fs.link}>All ({shown.length})</Text>
          </Pressable>
          <Text style={[fs.muted, { flex: 1 }]}>{selected.size} selected</Text>
          <Pressable
            disabled={!selected.size}
            style={!selected.size && { opacity: 0.35 }}
            accessibilityLabel="Remove from album"
            onPress={() =>
              Alert.alert(`Remove ${photoCountLabel(selected.size)} from this album?`, "The photos stay in Photos.", [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Remove",
                  style: "destructive",
                  onPress: async () => {
                    await lib.removeFromAlbum(album.id, selected);
                    endSelecting();
                  },
                },
              ])
            }
          >
            <Ionicons name="remove-circle-outline" size={24} color={ACCENT} />
          </Pressable>
          <Pressable
            disabled={!selected.size}
            style={!selected.size && { opacity: 0.35 }}
            accessibilityLabel="Delete photos"
            onPress={() =>
              confirmDeletePhotos(selected.size, async () => {
                await lib.deletePhotos([...selected]);
                endSelecting();
              })
            }
          >
            <Ionicons name="trash-outline" size={24} color={DANGER} />
          </Pressable>
        </View>
      )}

      <PhotoViewer
        photos={shown}
        index={viewing}
        peopleOf={(pid) => lib.peopleNames.get(pid) ?? []}
        onClose={() => setViewing(null)}
        onFavorite={(p, next) => void lib.toggleFavorite(p, next)}
        onDelete={(p) =>
          confirmDeletePhotos(1, async () => {
            if (shown.length <= 1) setViewing(null);
            else setViewing((i) => (i != null && i >= shown.length - 1 ? i - 1 : i));
            await lib.deletePhotos([p.id]);
          })
        }
      />
      <OptionSheet
        visible={personSheet}
        title="Person"
        options={[{ value: "", label: "Anyone" }, ...lib.people.map((p) => ({ value: p.id, label: `${p.emoji ? `${p.emoji} ` : ""}${p.name}` }))]}
        selected={personId}
        onPick={(v) => router.setParams({ person: v || undefined } as Record<string, string>)}
        onClose={() => setPersonSheet(false)}
      />
      <AlbumEditModal
        visible={editOpen}
        album={album}
        onClose={() => setEditOpen(false)}
        onSaved={lib.load}
        onDelete={() => {
          setEditOpen(false);
          deleteAlbum();
        }}
      />
    </SafeAreaView>
  );
}

function AlbumEditModal({
  visible,
  album,
  onClose,
  onSaved,
  onDelete,
}: {
  visible: boolean;
  album: Album;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  onDelete: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tripIds, setTripIds] = useState<string[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [busy, setBusy] = useState(false);
  const st = formStyles;

  useEffect(() => {
    if (!visible) return;
    setName(album.name);
    setDescription(album.description ?? "");
    setTripIds((album.tripIds ?? []).filter((t): t is string => !!t));
    void listAllPages<Trip>(getClient().models.homeTrip, { limit: 500 })
      .then((rows) => setTrips(rows.sort((a, b) => b.startDate.localeCompare(a.startDate))))
      .catch(() => {});
  }, [visible, album]);

  const { box, shown } = useChipSearch(trips, (t) => t.name, (t) => tripIds.includes(t.id));

  async function save() {
    if (!name.trim()) return;
    setBusy(true);
    const { errors } = await getClient().models.homeAlbum.update({ id: album.id, name: name.trim(), description: description.trim() || null, tripIds });
    setBusy(false);
    if (errors?.length) return Alert.alert("Couldn't save", errors[0].message);
    await onSaved();
    onClose();
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={st.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={st.header}>
          <Pressable onPress={onClose} disabled={busy}>
            <Text style={st.cancel}>Cancel</Text>
          </Pressable>
          <Text style={st.headerTitle}>Edit album</Text>
          <Pressable onPress={save} disabled={busy || !name.trim()}>
            {busy ? <ActivityIndicator /> : <Text style={[st.save, !name.trim() && st.disabled]}>Save</Text>}
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">
          <Text style={st.label}>Name</Text>
          <TextInput style={st.input} value={name} onChangeText={setName} editable={!busy} />
          <Text style={st.label}>Description</Text>
          <TextInput style={[st.input, st.multiline]} value={description} onChangeText={setDescription} multiline editable={!busy} />
          <Text style={st.label}>Linked trips</Text>
          <Text style={st.hint}>Trips that show this album on their screen.</Text>
          {box}
          <View style={st.chipRow}>
            {shown.map((t) => {
              const on = tripIds.includes(t.id);
              return (
                <Pressable
                  key={t.id}
                  onPress={() => setTripIds((prev) => (on ? prev.filter((x) => x !== t.id) : [...prev, t.id]))}
                  disabled={busy}
                  style={[st.chip, on && st.chipOn]}
                >
                  <Text style={[st.chipText, on && st.chipTextOn]}>{t.name}</Text>
                </Pressable>
              );
            })}
            {trips.length === 0 && <Text style={st.hint}>No trips yet.</Text>}
          </View>
          <Pressable onPress={onDelete} style={st.deleteBtn} disabled={busy}>
            <Text style={st.deleteText}>Delete album</Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
