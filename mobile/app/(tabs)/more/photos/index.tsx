// Photos, the native twin of /photos and /albums: every photo newest first,
// filtered by album (or Unfiled), person (matched faces), favorites and
// dates; tap one to view it full screen, or Select to add many to an album,
// take them out of the filtered album, or delete them. Upload takes photos
// from the camera or library (into the filtered album, if any). The Albums
// tab lists the albums with their covers; tap one for its screen
// (photos/album/[id]), + makes a new one. The filters and tab live in the
// route params (?album ?person ?from ?to ?favorites ?tab), the same as the
// web's query, so a shared /photos or /albums link opens here
// (lib/deep-link.ts). Rules: lib/photos.ts.

import { useMemo, useState } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../../lib/amplify";
import { pickAndUploadPhotos } from "../../../../lib/photos-upload";
import { ScreenHeader } from "../../../../components/ScreenHeader";
import { HeaderButton, fs, ACCENT, DANGER } from "../../../../components/finance/ui";
import { DateField } from "../../../../components/finance/form";
import { OptionSheet } from "../../../../components/wardrobe/shared";
import { formStyles } from "../../../../components/person-form-styles";
import { PhotoGrid, photoToolbarStyle } from "../../../../components/photos/PhotoGrid";
import { PhotoViewer } from "../../../../components/photos/PhotoViewer";
import { choosePhotoSource, confirmDeletePhotos, usePhotoLibrary, type Photo } from "../../../../components/photos/usePhotoLibrary";
import { photoUrl } from "../../../../../lib/image-loader";
import { ALL_PHOTOS, UNFILED, albumCover, albumPhotoCounts, filterPhotos, photoCountLabel, photoFilterActive } from "../../../../../lib/photos";

type Params = { tab?: string; album?: string; person?: string; from?: string; to?: string; favorites?: string };

export default function Photos() {
  const params = useLocalSearchParams<Params>();
  const tab = params.tab === "albums" ? "albums" : "photos";
  const albumId = params.album || ALL_PHOTOS;
  const personId = params.person || "";
  const from = params.from || "";
  const to = params.to || "";
  const favoritesOnly = params.favorites === "1";
  const setParams = (p: Partial<Record<keyof Params, string | undefined>>) => router.setParams(p as Record<string, string>);

  const lib = usePhotoLibrary();
  const [refreshing, setRefreshing] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewing, setViewing] = useState<number | null>(null);
  const [sheet, setSheet] = useState<"album" | "person" | "addTo" | null>(null);
  // Photos the "Add to album" sheet acts on (a selection, or the one being viewed).
  const [addIds, setAddIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [newAlbumOpen, setNewAlbumOpen] = useState(false);
  const [showDates, setShowDates] = useState(!!(from || to));

  const filter = { albumId, personId, from, to, favoritesOnly };
  const shown = useMemo(
    () => filterPhotos(lib.photos, filter, { albumsByPhoto: lib.byPhoto, photosByPerson: lib.byPerson }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lib.photos, lib.byPhoto, lib.byPerson, albumId, personId, from, to, favoritesOnly],
  );
  const isAlbumFilter = albumId !== ALL_PHOTOS && albumId !== UNFILED;
  const albumName = albumId === UNFILED ? "Unfiled" : lib.albums.find((a) => a.id === albumId)?.name;
  const personName = lib.people.find((p) => p.id === personId)?.name;

  async function refresh() {
    setRefreshing(true);
    await lib.load();
    setRefreshing(false);
  }

  function upload() {
    choosePhotoSource(async (source) => {
      const n = await pickAndUploadPhotos(source, {
        albumId: isAlbumFilter ? albumId : undefined,
        onProgress: (done, total) => setUploading(`Uploading ${done + (done < total ? 1 : 0)} of ${total}…`),
      });
      setUploading(null);
      if (n) await lib.load();
    });
  }

  function endSelecting() {
    setSelecting(false);
    setSelected(new Set());
  }

  function bulkDelete() {
    confirmDeletePhotos(selected.size, async () => {
      await lib.deletePhotos([...selected]);
      endSelecting();
    });
  }

  function bulkRemove() {
    Alert.alert(`Remove ${selected.size} photo${selected.size === 1 ? "" : "s"} from ${albumName}?`, "The photos stay in Photos.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: async () => {
          await lib.removeFromAlbum(albumId, selected);
          endSelecting();
        },
      },
    ]);
  }

  const filters = (
    <View style={styles.filters}>
      <View style={fs.chipRow}>
        <FilterChip label={albumName ?? "All albums"} on={albumId !== ALL_PHOTOS} icon="folder-outline" onPress={() => setSheet("album")} />
        {lib.people.length > 0 && <FilterChip label={personName ?? "Anyone"} on={!!personId} icon="person-outline" onPress={() => setSheet("person")} />}
        <FilterChip label="Favorites" on={favoritesOnly} icon={favoritesOnly ? "heart" : "heart-outline"} onPress={() => setParams({ favorites: favoritesOnly ? undefined : "1" })} />
        <FilterChip label="Dates" on={!!(from || to)} icon="calendar-outline" onPress={() => setShowDates((v) => !v)} />
        {photoFilterActive(filter) && (
          <Pressable onPress={() => setParams({ album: undefined, person: undefined, from: undefined, to: undefined, favorites: undefined })} hitSlop={6} style={{ justifyContent: "center" }}>
            <Text style={fs.link}>Clear</Text>
          </Pressable>
        )}
      </View>
      {showDates && (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <DateField value={from} onChange={(v) => setParams({ from: v || undefined })} placeholder="From" clearable />
          </View>
          <View style={{ flex: 1 }}>
            <DateField value={to} onChange={(v) => setParams({ to: v || undefined })} placeholder="To" clearable />
          </View>
        </View>
      )}
      <Text style={fs.muted}>{uploading ?? photoCountLabel(shown.length)}</Text>
    </View>
  );

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader
        title={tab === "albums" ? "Albums" : "Photos"}
        right={
          tab === "albums" ? (
            <HeaderButton icon="add" onPress={() => setNewAlbumOpen(true)} />
          ) : (
            <View style={{ flexDirection: "row" }}>
              <HeaderButton icon="cloud-upload-outline" onPress={upload} busy={!!uploading} />
              <Pressable onPress={() => (selecting ? endSelecting() : setSelecting(true))} hitSlop={8} style={{ justifyContent: "center", paddingHorizontal: 6 }}>
                <Text style={fs.link}>{selecting ? "Cancel" : "Select"}</Text>
              </Pressable>
            </View>
          )
        }
      />
      <View style={styles.tabs}>
        {(["photos", "albums"] as const).map((t) => (
          <Pressable key={t} onPress={() => setParams({ tab: t === "albums" ? "albums" : undefined })} style={[styles.tab, tab === t && styles.tabOn]}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>{t === "albums" ? "Albums" : "Photos"}</Text>
          </Pressable>
        ))}
      </View>

      {lib.loading ? (
        <View style={fs.center}>
          <ActivityIndicator />
        </View>
      ) : tab === "albums" ? (
        <AlbumsGrid lib={lib} refreshing={refreshing} onRefresh={refresh} />
      ) : (
        <>
          <PhotoGrid
            photos={shown}
            selecting={selecting}
            selected={selected}
            header={filters}
            empty={lib.photos.length ? "No photos match." : "No photos yet. Upload some with the cloud button."}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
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
            <View style={styles.toolbar}>
              <Pressable onPress={() => setSelected(new Set(shown.map((p) => p.id)))} hitSlop={6}>
                <Text style={fs.link}>All ({shown.length})</Text>
              </Pressable>
              <Text style={[fs.muted, { flex: 1 }]}>{selected.size} selected</Text>
              <ToolbarIcon
                icon="folder-open-outline"
                disabled={!selected.size || !lib.albums.length}
                onPress={() => {
                  setAddIds([...selected]);
                  setSheet("addTo");
                }}
                label="Add to album"
              />
              {isAlbumFilter && <ToolbarIcon icon="remove-circle-outline" disabled={!selected.size} onPress={bulkRemove} label="Remove from album" />}
              <ToolbarIcon icon="trash-outline" color={DANGER} disabled={!selected.size} onPress={bulkDelete} label="Delete" />
            </View>
          )}
        </>
      )}

      <PhotoViewer
        photos={shown}
        index={viewing}
        peopleOf={(id) => lib.peopleNames.get(id) ?? []}
        onClose={() => setViewing(null)}
        onFavorite={(p, next) => void lib.toggleFavorite(p, next)}
        onAddToAlbum={
          lib.albums.length
            ? (p: Photo) => {
                setAddIds([p.id]);
                setSheet("addTo");
              }
            : undefined
        }
        onDelete={(p) =>
          confirmDeletePhotos(1, async () => {
            if (shown.length <= 1) setViewing(null);
            else setViewing((i) => (i != null && i >= shown.length - 1 ? i - 1 : i));
            await lib.deletePhotos([p.id]);
          })
        }
      />

      <OptionSheet
        visible={sheet === "album"}
        title="Album"
        options={[{ value: ALL_PHOTOS, label: "All photos" }, { value: UNFILED, label: "Unfiled" }, ...lib.albums.map((a) => ({ value: a.id, label: a.name }))]}
        selected={albumId}
        onPick={(v) => setParams({ album: v === ALL_PHOTOS ? undefined : v })}
        onClose={() => setSheet(null)}
      />
      <OptionSheet
        visible={sheet === "person"}
        title="Person"
        options={[{ value: "", label: "Anyone" }, ...lib.people.map((p) => ({ value: p.id, label: `${p.emoji ? `${p.emoji} ` : ""}${p.name}` }))]}
        selected={personId}
        onPick={(v) => setParams({ person: v || undefined })}
        onClose={() => setSheet(null)}
      />
      <OptionSheet
        visible={sheet === "addTo"}
        title={`Add ${addIds.length} photo${addIds.length === 1 ? "" : "s"} to album`}
        options={lib.albums.map((a) => ({ value: a.id, label: a.name }))}
        onPick={async (v) => {
          await lib.addToAlbum(v, addIds);
          if (selecting) endSelecting();
          Alert.alert("Added", `${photoCountLabel(addIds.length)} in ${lib.albums.find((a) => a.id === v)?.name ?? "the album"}.`);
        }}
        onClose={() => setSheet(null)}
      />
      <NewAlbumModal visible={newAlbumOpen} onClose={() => setNewAlbumOpen(false)} />
    </SafeAreaView>
  );
}

function AlbumsGrid({ lib, refreshing, onRefresh }: { lib: ReturnType<typeof usePhotoLibrary>; refreshing: boolean; onRefresh: () => void }) {
  const { width } = useWindowDimensions();
  const tile = Math.floor((width - 32 - 12) / 2);
  const counts = useMemo(() => albumPhotoCounts(lib.joins), [lib.joins]);
  // Newest album first, like the web's Albums page.
  const albums = useMemo(() => [...lib.albums].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [lib.albums]);
  return (
    <ScrollView contentContainerStyle={styles.albumGrid} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}>
      {albums.length === 0 && <Text style={fs.empty}>No albums yet. Make one with + to start organizing photos.</Text>}
      {albums.map((a) => {
        const cover = albumCover(a, lib.joins, lib.photosById);
        return (
          <Pressable key={a.id} onPress={() => router.push(`/more/photos/album/${a.id}` as any)} style={({ pressed }) => [{ width: tile }, pressed && fs.pressed]}>
            {cover ? (
              <Image source={{ uri: photoUrl(cover.s3key, 400, 70) }} style={{ width: tile, height: tile, borderRadius: 8, backgroundColor: "#eee" }} contentFit="cover" />
            ) : (
              <View style={[styles.noCover, { width: tile, height: tile }]}>
                <Ionicons name="images-outline" size={32} color="#bbb" />
              </View>
            )}
            <Text style={styles.albumName} numberOfLines={1}>
              {a.name}
            </Text>
            <Text style={fs.muted}>{photoCountLabel(counts.get(a.id) ?? 0)}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function NewAlbumModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const st = formStyles;
  async function create() {
    if (!name.trim()) return;
    setBusy(true);
    const { data, errors } = await getClient().models.homeAlbum.create({ name: name.trim(), description: description.trim() || null });
    setBusy(false);
    if (errors?.length || !data) return Alert.alert("Couldn't create the album", errors?.[0]?.message);
    setName("");
    setDescription("");
    onClose();
    router.push(`/more/photos/album/${data.id}` as any);
  }
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={st.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={st.header}>
          <Pressable onPress={onClose} disabled={busy}>
            <Text style={st.cancel}>Cancel</Text>
          </Pressable>
          <Text style={st.headerTitle}>New album</Text>
          <Pressable onPress={create} disabled={busy || !name.trim()}>
            {busy ? <ActivityIndicator /> : <Text style={[st.save, !name.trim() && st.disabled]}>Create</Text>}
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">
          <Text style={st.label}>Name</Text>
          <TextInput style={st.input} value={name} onChangeText={setName} placeholder="Italy 2026" placeholderTextColor="#aaa" autoFocus />
          <Text style={st.label}>Description</Text>
          <TextInput style={[st.input, st.multiline]} value={description} onChangeText={setDescription} multiline />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function FilterChip({ label, on, icon, onPress }: { label: string; on: boolean; icon: keyof typeof Ionicons.glyphMap; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[fs.chip, styles.filterChip, on && { backgroundColor: ACCENT, borderColor: ACCENT }]}>
      <Ionicons name={icon} size={14} color={on ? "#fff" : "#666"} />
      <Text style={[fs.chipText, on && fs.chipTextOn]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function ToolbarIcon({ icon, onPress, disabled, color = ACCENT, label }: { icon: keyof typeof Ionicons.glyphMap; onPress: () => void; disabled?: boolean; color?: string; label: string }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={8} accessibilityLabel={label} style={disabled && { opacity: 0.35 }}>
      <Ionicons name={icon} size={24} color={color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", marginHorizontal: 16, marginBottom: 8, backgroundColor: "#ebe7e4", borderRadius: 9, padding: 2 },
  tab: { flex: 1, alignItems: "center", paddingVertical: 6, borderRadius: 7 },
  tabOn: { backgroundColor: "#fff" },
  tabText: { fontSize: 14, color: "#666" },
  tabTextOn: { color: "#222", fontWeight: "600" },
  filters: { paddingHorizontal: 16, paddingBottom: 8, gap: 8 },
  filterChip: { flexDirection: "row", alignItems: "center", gap: 4 },
  toolbar: photoToolbarStyle,
  albumGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12, paddingHorizontal: 16, paddingBottom: 40 },
  noCover: { borderRadius: 8, backgroundColor: "#eee", alignItems: "center", justifyContent: "center" },
  albumName: { fontSize: 14, fontWeight: "500", marginTop: 6 },
});
