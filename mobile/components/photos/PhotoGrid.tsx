// The phone's photo grid (Photos and an album): square thumbnails through the
// photo CDN (lib/image-loader.ts, like TripPhotos and the web's PhotoGrid),
// a heart on favorites, and a selection mode where a tap ticks a photo.

import { memo } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";

import { photoUrl } from "../../../lib/image-loader";

export type GridPhoto = { id: string; s3key: string; isFavorite?: boolean | null };

const COLS = 3;
const GAP = 2;

export function PhotoGrid<P extends GridPhoto>({
  photos,
  selecting,
  selected,
  onPress,
  header,
  empty,
  refreshControl,
}: {
  photos: P[];
  selecting: boolean;
  selected: Set<string>;
  onPress: (p: P, index: number) => void;
  header?: React.ReactElement | null;
  empty?: string;
  refreshControl?: React.ReactElement<any>;
}) {
  const { width } = useWindowDimensions();
  const tile = Math.floor((width - GAP * (COLS - 1)) / COLS);
  return (
    <FlatList
      data={photos}
      keyExtractor={(p) => p.id}
      numColumns={COLS}
      columnWrapperStyle={{ gap: GAP }}
      contentContainerStyle={{ gap: GAP, paddingBottom: 60 }}
      ListHeaderComponent={header}
      ListEmptyComponent={empty ? <Text style={styles.empty}>{empty}</Text> : null}
      refreshControl={refreshControl}
      initialNumToRender={30}
      windowSize={7}
      removeClippedSubviews
      renderItem={({ item, index }) => <Tile photo={item} size={tile} selecting={selecting} on={selected.has(item.id)} onPress={() => onPress(item, index)} />}
    />
  );
}

const Tile = memo(function Tile({ photo, size, selecting, on, onPress }: { photo: GridPhoto; size: number; selecting: boolean; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={{ width: size, height: size }}>
      <Image source={{ uri: photoUrl(photo.s3key, 400, 70) }} style={{ width: size, height: size, backgroundColor: "#eee" }} contentFit="cover" recyclingKey={photo.id} transition={100} />
      {photo.isFavorite && !selecting && (
        <View style={styles.heart}>
          <Ionicons name="heart" size={14} color="#fff" />
        </View>
      )}
      {selecting && (
        <View style={[StyleSheet.absoluteFill, on && styles.selectedTint]}>
          <View style={styles.tick}>
            <Ionicons name={on ? "checkmark-circle" : "ellipse-outline"} size={22} color={on ? "#2563eb" : "#fff"} />
          </View>
        </View>
      )}
    </Pressable>
  );
});

/** The bar under the grid while selecting. */
export const photoToolbarStyle = {
  flexDirection: "row",
  alignItems: "center",
  gap: 18,
  paddingHorizontal: 16,
  paddingVertical: 12,
  backgroundColor: "#fff",
  borderTopWidth: StyleSheet.hairlineWidth,
  borderTopColor: "#ddd",
} as const;

const styles = StyleSheet.create({
  empty: { color: "#888", padding: 24, textAlign: "center" },
  heart: { position: "absolute", bottom: 4, left: 4, shadowColor: "#000", shadowOpacity: 0.4, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } },
  selectedTint: { backgroundColor: "rgba(255,255,255,0.35)" },
  tick: { position: "absolute", top: 4, right: 4 },
});
