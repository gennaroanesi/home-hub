// Full-screen photo viewer for the phone's Photos / album screens: swipe
// between the photos of the current view, with when it was taken, who's in
// it, and favorite / add to album / delete. Images come resized from the
// photo CDN (lib/image-loader.ts).

import { useEffect, useRef, useState } from "react";
import { FlatList, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { photoUrl } from "../../../lib/image-loader";
import { photoTime } from "../../../lib/photos";

export type ViewerPhoto = { id: string; s3key: string; takenAt?: string | null; createdAt: string; isFavorite?: boolean | null; originalFilename?: string | null };

export function PhotoViewer<P extends ViewerPhoto>({
  photos,
  index,
  peopleOf,
  onClose,
  onFavorite,
  onAddToAlbum,
  onDelete,
}: {
  photos: P[];
  /** The photo opened; null = closed. */
  index: number | null;
  peopleOf?: (photoId: string) => string[];
  onClose: () => void;
  onFavorite: (p: P, next: boolean) => void;
  onAddToAlbum?: (p: P) => void;
  onDelete: (p: P) => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [current, setCurrent] = useState(index ?? 0);
  const list = useRef<FlatList<P>>(null);
  useEffect(() => {
    if (index != null) setCurrent(index);
  }, [index]);

  const photo = photos[Math.min(current, photos.length - 1)];
  const when = photo ? new Date(photoTime(photo)) : null;
  const people = photo && peopleOf ? peopleOf(photo.id) : [];

  return (
    <Modal visible={index != null && photos.length > 0} animationType="fade" onRequestClose={onClose} supportedOrientations={["portrait", "landscape"]}>
      <View style={styles.screen}>
        {index != null && (
          <FlatList
            ref={list}
            data={photos}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            initialScrollIndex={Math.min(index, photos.length - 1)}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            keyExtractor={(p) => p.id}
            windowSize={3}
            initialNumToRender={1}
            onMomentumScrollEnd={(e) => setCurrent(Math.round(e.nativeEvent.contentOffset.x / width))}
            renderItem={({ item }) => (
              <View style={{ width, height, justifyContent: "center" }}>
                <Image source={{ uri: photoUrl(item.s3key, 2000, 85) }} placeholder={{ uri: photoUrl(item.s3key, 400, 70) }} style={{ width, height: height - insets.top - insets.bottom - 120 }} contentFit="contain" />
              </View>
            )}
          />
        )}
        <View style={[styles.top, { top: insets.top + 6 }]}>
          <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
            <Ionicons name="close" size={30} color="#fff" />
          </Pressable>
          <Text style={styles.counter}>
            {photos.length ? `${Math.min(current, photos.length - 1) + 1} / ${photos.length}` : ""}
          </Text>
        </View>
        {photo && (
          <View style={[styles.bottom, { paddingBottom: insets.bottom + 10 }]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.when}>
                {when && !Number.isNaN(when.getTime())
                  ? when.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
                  : ""}
              </Text>
              {people.length > 0 && (
                <Text style={styles.sub} numberOfLines={1}>
                  {people.join(", ")}
                </Text>
              )}
            </View>
            <Pressable onPress={() => onFavorite(photo, !photo.isFavorite)} hitSlop={10} accessibilityLabel={photo.isFavorite ? "Unfavorite" : "Favorite"}>
              <Ionicons name={photo.isFavorite ? "heart" : "heart-outline"} size={26} color={photo.isFavorite ? "#ef4444" : "#fff"} />
            </Pressable>
            {onAddToAlbum && (
              <Pressable onPress={() => onAddToAlbum(photo)} hitSlop={10} accessibilityLabel="Add to album">
                <Ionicons name="folder-open-outline" size={25} color="#fff" />
              </Pressable>
            )}
            <Pressable onPress={() => onDelete(photo)} hitSlop={10} accessibilityLabel="Delete photo">
              <Ionicons name="trash-outline" size={25} color="#fff" />
            </Pressable>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#000" },
  top: { position: "absolute", left: 16, right: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  counter: { color: "#ddd", fontSize: 14 },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", alignItems: "center", gap: 22, paddingHorizontal: 18, paddingTop: 12, backgroundColor: "rgba(0,0,0,0.55)" },
  when: { color: "#fff", fontSize: 14, fontWeight: "500" },
  sub: { color: "#ccc", fontSize: 12, marginTop: 2 },
});
