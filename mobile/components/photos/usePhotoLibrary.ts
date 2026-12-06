// Everything the phone's Photos and album screens read and write: photos
// (newest first), albums, album membership, people and the faces matched on
// photos (for "who's in it" and the person filter). Paged with listAllPages
// like the web pages. The view rules are lib/photos.ts.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert } from "react-native";

import { getClient } from "../../lib/amplify";
import { callOp } from "../../lib/ops";
import { listAllPages } from "../../../lib/list-all";
import { albumsByPhoto, photosByPerson, photosToAdd, sortPhotosNewest } from "../../../lib/photos";
import type { Schema } from "../../../amplify/data/resource";

export type Photo = Schema["homePhoto"]["type"];
export type Album = Schema["homeAlbum"]["type"];
export type AlbumPhoto = Schema["homeAlbumPhoto"]["type"];
type Person = Schema["homePerson"]["type"];
type PhotoFace = Schema["homePhotoFace"]["type"];

export function usePhotoLibrary() {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [joins, setJoins] = useState<AlbumPhoto[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [faces, setFaces] = useState<PhotoFace[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const client = getClient();
    try {
      const [p, a, j, pe, f] = await Promise.all([
        listAllPages<Photo>(client.models.homePhoto, { limit: 1000 }),
        listAllPages<Album>(client.models.homeAlbum, { limit: 500 }),
        listAllPages<AlbumPhoto>(client.models.homeAlbumPhoto, { limit: 1000 }),
        listAllPages<Person>(client.models.homePerson, { limit: 100 }),
        listAllPages<PhotoFace>(client.models.homePhotoFace, { limit: 1000 }).catch(() => [] as PhotoFace[]),
      ]);
      setPhotos(sortPhotosNewest(p));
      setAlbums(a.sort((x, y) => x.name.localeCompare(y.name)));
      setJoins(j);
      setPeople(pe.sort((x, y) => x.name.localeCompare(y.name)));
      setFaces(f);
    } catch (err: any) {
      Alert.alert("Couldn't load photos", err?.message ?? String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const byPhoto = useMemo(() => albumsByPhoto(joins), [joins]);
  const byPerson = useMemo(() => photosByPerson(faces), [faces]);
  const photosById = useMemo(() => new Map(photos.map((p) => [p.id, p])), [photos]);
  const peopleNames = useMemo(() => {
    const names = new Map(people.map((p) => [p.id, p.name]));
    const out = new Map<string, string[]>();
    for (const f of faces) {
      const n = f.personId ? names.get(f.personId) : undefined;
      if (!n) continue;
      const list = out.get(f.photoId) ?? [];
      if (!list.includes(n)) list.push(n);
      out.set(f.photoId, list);
    }
    return out;
  }, [faces, people]);

  async function toggleFavorite(photo: Photo, next: boolean) {
    setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, isFavorite: next } : p)));
    const { errors } = await getClient()
      .models.homePhoto.update({ id: photo.id, isFavorite: next })
      .catch((e) => ({ errors: [{ message: String(e) }] }));
    if (errors?.length) setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, isFavorite: !next } : p)));
  }

  /** Deletes the photos for good (albums, face tags, the image): delete_photos. */
  async function deletePhotos(ids: string[]) {
    if (!ids.length) return;
    const res = await callOp("delete_photos", { photoIds: ids });
    if ("error" in res) throw new Error(res.error);
    const gone = new Set(res.result.deleted);
    setPhotos((prev) => prev.filter((p) => !gone.has(p.id)));
    setJoins((prev) => prev.filter((j) => !gone.has(j.photoId)));
  }

  async function addToAlbum(albumId: string, ids: Iterable<string>) {
    const client = getClient();
    for (const photoId of photosToAdd(albumId, ids, joins)) await client.models.homeAlbumPhoto.create({ albumId, photoId, sortOrder: 0 });
    await load();
  }

  async function removeFromAlbum(albumId: string, ids: Iterable<string>) {
    const set = new Set(ids);
    const client = getClient();
    for (const j of joins.filter((x) => x.albumId === albumId && set.has(x.photoId))) await client.models.homeAlbumPhoto.delete({ id: j.id });
    await load();
  }

  return { photos, albums, joins, people, loading, load, byPhoto, byPerson, photosById, peopleNames, toggleFavorite, deletePhotos, addToAlbum, removeFromAlbum };
}

/** "Delete 3 photos?" then delete. */
export function confirmDeletePhotos(count: number, onConfirm: () => void | Promise<void>) {
  Alert.alert(`Delete ${count} photo${count === 1 ? "" : "s"}?`, "They're removed from every album too. This can't be undone.", [
    { text: "Cancel", style: "cancel" },
    {
      text: "Delete",
      style: "destructive",
      onPress: () => {
        Promise.resolve(onConfirm()).catch((err) => Alert.alert("Couldn't delete", err instanceof Error ? err.message : String(err)));
      },
    },
  ]);
}

/** Ask camera or library. */
export function choosePhotoSource(onPick: (source: "camera" | "library") => void) {
  Alert.alert("Add photos", undefined, [
    { text: "Take a photo", onPress: () => onPick("camera") },
    { text: "Choose from library", onPress: () => onPick("library") },
    { text: "Cancel", style: "cancel" },
  ]);
}
