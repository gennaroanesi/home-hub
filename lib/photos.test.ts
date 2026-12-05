import { describe, expect, it } from "vitest";
import {
  UNFILED,
  albumCover,
  albumPhotoCounts,
  albumsByPhoto,
  parseExifDate,
  filterPhotos,
  photoFilterActive,
  photosByPerson,
  photosToAdd,
  sortPhotosNewest,
} from "./photos";

const photos = [
  { id: "a", s3key: "a.jpg", takenAt: "2026-05-01T10:00:00Z", createdAt: "2026-06-01T00:00:00Z", isFavorite: true },
  { id: "b", s3key: "b.jpg", takenAt: null, createdAt: "2026-07-01T00:00:00Z" },
  { id: "c", s3key: "c.jpg", takenAt: "2026-03-15T10:00:00Z", createdAt: "2026-06-01T00:00:00Z" },
];
const joins = [
  { id: "j1", albumId: "italy", photoId: "a", sortOrder: 2 },
  { id: "j2", albumId: "italy", photoId: "c", sortOrder: 1 },
];
const maps = { albumsByPhoto: albumsByPhoto(joins), photosByPerson: photosByPerson([{ photoId: "c", personId: "p1" }, { photoId: "b", personId: null }]) };

describe("photos", () => {
  it("sorts newest first by when taken, else uploaded", () => {
    expect(sortPhotosNewest(photos).map((p) => p.id)).toEqual(["b", "a", "c"]);
  });
  it("filters by album, unfiled, person, favorites and dates", () => {
    expect(filterPhotos(photos, { albumId: "italy" }, maps).map((p) => p.id)).toEqual(["a", "c"]);
    expect(filterPhotos(photos, { albumId: UNFILED }, maps).map((p) => p.id)).toEqual(["b"]);
    expect(filterPhotos(photos, { personId: "p1" }, maps).map((p) => p.id)).toEqual(["c"]);
    expect(filterPhotos(photos, { personId: "nobody" }, maps)).toEqual([]);
    expect(filterPhotos(photos, { favoritesOnly: true }, maps).map((p) => p.id)).toEqual(["a"]);
    expect(filterPhotos(photos, { from: "2026-04-01", to: "2026-05-01" }, maps).map((p) => p.id)).toEqual(["a"]);
    expect(photoFilterActive({ albumId: "all" })).toBe(false);
    expect(photoFilterActive({ favoritesOnly: true })).toBe(true);
  });
  it("counts albums and picks a cover", () => {
    expect(albumPhotoCounts(joins).get("italy")).toBe(2);
    const byId = new Map(photos.map((p) => [p.id, p]));
    expect(albumCover({ id: "italy" }, joins, byId)?.id).toBe("c");
    expect(albumCover({ id: "italy", coverPhotoId: "a" }, joins, byId)?.id).toBe("a");
    expect(albumCover({ id: "empty" }, joins, byId)).toBeNull();
  });
  it("adds only photos not already in the album", () => {
    expect(photosToAdd("italy", ["a", "b", "b"], joins)).toEqual(["b"]);
  });
});

describe("parseExifDate", () => {
  it("reads the camera's local time with its offset", () => {
    expect(parseExifDate("2026:05:01 10:00:00", -5)).toBe("2026-05-01T15:00:00.000Z");
    expect(parseExifDate("2026:05:01 10:00:00")).toBe("2026-05-01T10:00:00.000Z");
    expect(parseExifDate(undefined)).toBeNull();
  });
});
