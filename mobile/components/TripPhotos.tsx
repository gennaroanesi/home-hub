// A trip's photos on the phone trip screen, like the web trip page's
// Photos section: every photo in an album linked to the trip
// (homeAlbum.tripIds), newest first, as a grid; tap one to see it full
// screen. Images come through the photo CDN (lib/image-loader.ts), as the
// wardrobe's do. Uploading to the trip's album stays on the web for now.

import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { getClient } from "../lib/amplify";
import { listAllPages } from "../../lib/list-all";
import { originalPhotoUrl, photoUrl } from "../../lib/image-loader";

type Photo = { id: string; s3key: string; takenAt?: string | null; createdAt: string };

const COLS = 3;
const GAP = 4;

export function TripPhotos({ tripId }: { tripId: string }) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewing, setViewing] = useState<Photo | null>(null);
  const { width } = useWindowDimensions();
  const tile = Math.floor((width - 40 - GAP * (COLS - 1)) / COLS);

  const load = useCallback(async () => {
    const client = getClient();
    const albums = await listAllPages<{ id: string; tripIds?: (string | null)[] | null }>(client.models.homeAlbum);
    const linked = albums.filter((a) => (a.tripIds ?? []).includes(tripId));
    const joins = (
      await Promise.all(linked.map((a) => listAllPages<{ photoId: string }>(client.models.homeAlbumPhoto, { filter: { albumId: { eq: a.id } }, limit: 1000 })))
    ).flat();
    const ids = [...new Set(joins.map((j) => j.photoId))];
    const rows = await Promise.all(ids.map((id) => client.models.homePhoto.get({ id }).then((r) => r.data as Photo | null).catch(() => null)));
    setPhotos(
      rows
        .filter((p): p is Photo => !!p?.s3key)
        .sort((a, b) => (b.takenAt ?? b.createdAt).localeCompare(a.takenAt ?? a.createdAt)),
    );
    setLoading(false);
  }, [tripId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!loading && photos.length === 0) return null;
  return (
    <View>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionLabel}>Photos{photos.length ? ` · ${photos.length}` : ""}</Text>
      </View>
      {loading ? (
        <ActivityIndicator style={{ marginVertical: 8 }} />
      ) : (
        <View style={styles.grid}>
          {photos.map((p) => (
            <Pressable key={p.id} onPress={() => setViewing(p)}>
              <Image source={{ uri: photoUrl(p.s3key, 400, 70) }} style={{ width: tile, height: tile, borderRadius: 6, backgroundColor: "#eee" }} />
            </Pressable>
          ))}
        </View>
      )}
      <Modal visible={!!viewing} animationType="fade" transparent onRequestClose={() => setViewing(null)}>
        <View style={styles.viewer}>
          {viewing && <Image source={{ uri: originalPhotoUrl(viewing.s3key) }} style={{ flex: 1, width: "100%" }} resizeMode="contain" />}
          <Pressable onPress={() => setViewing(null)} hitSlop={12} style={styles.close} accessibilityLabel="Close">
            <Ionicons name="close" size={28} color="#fff" />
          </Pressable>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8, marginBottom: 6 },
  sectionLabel: { fontSize: 12, fontWeight: "600", color: "#888", textTransform: "uppercase", letterSpacing: 0.5 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP, marginBottom: 8 },
  viewer: { flex: 1, backgroundColor: "#000", justifyContent: "center" },
  close: { position: "absolute", top: 54, right: 18 },
});
