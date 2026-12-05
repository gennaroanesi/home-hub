// Photos and albums: which photos a view shows and in what order, album
// covers and counts. Pure, shared by the web pages (pages/photos.tsx,
// pages/albums/*) and the phone (mobile/app/(tabs)/more/photos/*).
// Images themselves come through the photo CDN (lib/image-loader.ts).

export interface PhotoLike {
  id: string;
  s3key: string;
  takenAt?: string | null;
  createdAt: string;
  isFavorite?: boolean | null;
}

export interface AlbumPhotoLike {
  id: string;
  albumId: string;
  photoId: string;
  sortOrder?: number | null;
}

export interface FaceLike {
  photoId: string;
  personId?: string | null;
}

/** The album filter's "every photo" and "in no album". */
export const ALL_PHOTOS = "all";
export const UNFILED = "unfiled";

/** When a photo was taken (upload time when its EXIF had none). */
export const photoTime = (p: Pick<PhotoLike, "takenAt" | "createdAt">): string => p.takenAt ?? p.createdAt;

/** Newest first. */
export function sortPhotosNewest<P extends Pick<PhotoLike, "takenAt" | "createdAt">>(photos: P[]): P[] {
  return [...photos].sort((a, b) => new Date(photoTime(b)).getTime() - new Date(photoTime(a)).getTime());
}

/** photoId → the albums it's in. */
export function albumsByPhoto(joins: Pick<AlbumPhotoLike, "albumId" | "photoId">[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const j of joins) {
    if (!map.has(j.photoId)) map.set(j.photoId, new Set());
    map.get(j.photoId)!.add(j.albumId);
  }
  return map;
}

/** personId → the photos their face was matched on. */
export function photosByPerson(faces: FaceLike[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const f of faces) {
    if (!f.personId) continue;
    if (!map.has(f.personId)) map.set(f.personId, new Set());
    map.get(f.personId)!.add(f.photoId);
  }
  return map;
}

export interface PhotoFilter {
  /** ALL_PHOTOS, UNFILED or an album id. */
  albumId?: string;
  /** ALL_PHOTOS / empty, or a person id. */
  personId?: string;
  /** YYYY-MM-DD, inclusive. */
  from?: string;
  to?: string;
  favoritesOnly?: boolean;
}

/** The photos a filter keeps, in the order given. */
export function filterPhotos<P extends PhotoLike>(
  photos: P[],
  f: PhotoFilter,
  maps: { albumsByPhoto: Map<string, Set<string>>; photosByPerson: Map<string, Set<string>> },
): P[] {
  let result = photos;
  const album = f.albumId || ALL_PHOTOS;
  if (album === UNFILED) result = result.filter((p) => !maps.albumsByPhoto.get(p.id)?.size);
  else if (album !== ALL_PHOTOS) result = result.filter((p) => maps.albumsByPhoto.get(p.id)?.has(album));
  if (f.personId && f.personId !== ALL_PHOTOS) {
    const set = maps.photosByPerson.get(f.personId);
    result = set ? result.filter((p) => set.has(p.id)) : [];
  }
  if (f.favoritesOnly) result = result.filter((p) => p.isFavorite);
  if (f.from) {
    const fromMs = new Date(f.from).getTime();
    result = result.filter((p) => new Date(photoTime(p)).getTime() >= fromMs);
  }
  if (f.to) {
    const toMs = new Date(`${f.to}T23:59:59.999`).getTime();
    result = result.filter((p) => new Date(photoTime(p)).getTime() <= toMs);
  }
  return result;
}

/** Whether any filter is on (shows "Clear"). */
export function photoFilterActive(f: PhotoFilter): boolean {
  return (!!f.albumId && f.albumId !== ALL_PHOTOS) || (!!f.personId && f.personId !== ALL_PHOTOS) || !!f.from || !!f.to || !!f.favoritesOnly;
}

/** How many photos each album has. */
export function albumPhotoCounts(joins: Pick<AlbumPhotoLike, "albumId">[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const j of joins) counts.set(j.albumId, (counts.get(j.albumId) ?? 0) + 1);
  return counts;
}

/** An album's cover: its chosen photo, else its first by sortOrder. */
export function albumCover<P extends { id: string }>(
  album: { id: string; coverPhotoId?: string | null },
  joins: AlbumPhotoLike[],
  photosById: Map<string, P>,
): P | null {
  if (album.coverPhotoId) {
    const explicit = photosById.get(album.coverPhotoId);
    if (explicit) return explicit;
  }
  const mine = joins.filter((j) => j.albumId === album.id).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  for (const j of mine) {
    const p = photosById.get(j.photoId);
    if (p) return p;
  }
  return null;
}

/** Join rows to create so `photoIds` are in `albumId` (photos already there are skipped). */
export function photosToAdd(albumId: string, photoIds: Iterable<string>, joins: Pick<AlbumPhotoLike, "albumId" | "photoId">[]): string[] {
  const existing = new Set(joins.filter((j) => j.albumId === albumId).map((j) => j.photoId));
  return [...new Set(photoIds)].filter((id) => !existing.has(id));
}

/** "3 photos". */
export const photoCountLabel = (n: number): string => `${n} photo${n === 1 ? "" : "s"}`;

/**
 * EXIF DateTimeOriginal ("2026:05:01 10:00:00", camera local time) with
 * its offset in hours (OffsetTimeOriginal "-05:00" → -5) → ISO UTC.
 */
export function parseExifDate(dateString?: string | null, tzOffset = 0): string | null {
  if (!dateString) return null;
  try {
    const parts = dateString.split(/\D/).map((p) => parseInt(p, 10));
    const [y, mo, d, h, mi, s] = parts;
    const utcMs = Date.UTC(y, mo - 1, d, h - (Number.isFinite(tzOffset) ? tzOffset : 0), mi, s);
    return new Date(utcMs).toISOString();
  } catch {
    return null;
  }
}
