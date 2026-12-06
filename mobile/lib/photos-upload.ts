// Photo file upload from the mobile app. Mirrors the documents-upload
// shape (presign on the web side, PUT to S3) against the photos endpoint.
//
//   1. POST /api/photos/upload-url with { contentType } → returns
//      { uploadUrl, s3key } where uploadUrl is a 5-minute presigned
//      PUT against s3://<HOME_HUB_BUCKET>/home/photos/<id>.<ext>.
//   2. PUT the file body to uploadUrl.
//
// The presign endpoint is auth-gated; authedFetch attaches the Cognito
// access token. The S3 PUT uses plain fetch (presigned URL is its own auth).

import { Alert, Image } from "react-native";
import ExifReader from "exifreader";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";

import { authedFetch } from "./authed-fetch";
import { getClient } from "./amplify";
import { parseExifDate } from "../../lib/photos";
import { photoMetaFromExif, type PhotoMeta } from "../../lib/photo-meta";

const WEB_BASE_URL =
  process.env.EXPO_PUBLIC_WEB_BASE_URL ?? "https://home.cristinegennaro.com";

interface PresignResponse {
  uploadUrl: string;
  s3key: string;
  expiresIn: number;
}

export interface UploadedPhotoFile {
  s3Key: string;
  contentType: string;
  sizeBytes: number;
  originalFilename: string;
}

export async function uploadPhotoFile(args: {
  uri: string;
  contentType: string;
  filename?: string;
}): Promise<UploadedPhotoFile> {
  const { uri, contentType } = args;

  const presignRes = await authedFetch(`${WEB_BASE_URL}/api/photos/upload-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contentType }),
  });
  if (!presignRes.ok) {
    const text = await presignRes.text().catch(() => "");
    throw new Error(`Photo presign failed (${presignRes.status}): ${text}`);
  }
  const { uploadUrl, s3key } = (await presignRes.json()) as PresignResponse;

  const fileRes = await fetch(uri);
  if (!fileRes.ok) {
    throw new Error(`Couldn't read local file (${fileRes.status})`);
  }
  const blob = await fileRes.blob();

  const putRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: blob,
  });
  if (!putRes.ok) {
    const text = await putRes.text().catch(() => "");
    throw new Error(`S3 upload failed (${putRes.status}): ${text}`);
  }

  return {
    s3Key: s3key,
    contentType,
    sizeBytes: blob.size,
    originalFilename: args.filename ?? extractFilename(uri),
  };
}

function extractFilename(uri: string): string {
  const last = uri.split("/").pop() ?? "photo";
  return last.split("?")[0] ?? "photo";
}

// ── Photos screen: pick, upload, register ───────────────────────────────────

/** What the picker's EXIF (a flat dict; iOS nests GPS under "{GPS}") gives a homePhoto row. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function photoFieldsFromExif(exif: Record<string, any> | null | undefined): { takenAt: string | null; latitude: number | null; longitude: number | null; altitude: number | null } {
  const out = { takenAt: null as string | null, latitude: null as number | null, longitude: null as number | null, altitude: null as number | null };
  if (!exif || typeof exif !== "object") return out;
  const tiff = exif["{Exif}"] ?? exif;
  const offset = parseInt(String(tiff.OffsetTimeOriginal ?? exif.OffsetTimeOriginal ?? "0"), 10);
  out.takenAt = parseExifDate(tiff.DateTimeOriginal ?? exif.DateTimeOriginal ?? null, offset);
  const gps = exif["{GPS}"];
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN);
  const lat = num(gps?.Latitude ?? exif.GPSLatitude);
  const lon = num(gps?.Longitude ?? exif.GPSLongitude);
  const alt = num(gps?.Altitude ?? exif.GPSAltitude);
  const latRef = String(gps?.LatitudeRef ?? exif.GPSLatitudeRef ?? "N");
  const lonRef = String(gps?.LongitudeRef ?? exif.GPSLongitudeRef ?? "E");
  if (Number.isFinite(lat)) out.latitude = latRef === "S" ? -Math.abs(lat) : Math.abs(lat);
  if (Number.isFinite(lon)) out.longitude = lonRef === "W" ? -Math.abs(lon) : Math.abs(lon);
  if (Number.isFinite(alt)) out.altitude = alt;
  return out;
}

/**
 * A shared file (the share sheet) uploaded as a photo: its date, place and
 * size read from the file's own EXIF (lib/photo-meta.ts, as the web
 * uploader does), then registered like a picked one.
 */
export async function uploadSharedPhoto(file: { uri: string; mimeType: string; fileName?: string }, albumId?: string | null): Promise<string> {
  let meta: PhotoMeta | null = null;
  try {
    meta = photoMetaFromExif(ExifReader.load((await new File(file.uri).bytes()).buffer as ArrayBuffer));
  } catch {
    // HEIC without readable EXIF, or not an image ExifReader knows: keep going without it.
  }
  if (!meta?.width || !meta?.height) {
    const size = await new Promise<{ width: number; height: number } | null>((resolve) =>
      Image.getSize(file.uri, (width, height) => resolve({ width, height }), () => resolve(null)),
    );
    if (size) meta = { ...(meta ?? photoMetaFromExif({})), width: size.width, height: size.height };
  }
  const uploaded = await uploadPhotoFile({ uri: file.uri, contentType: file.mimeType, filename: file.fileName });
  return registerPhoto(uploaded, meta ?? {}, albumId);
}

/** The homePhoto row for an uploaded file (+ the album join), from any way a photo comes in. */
async function registerPhoto(
  uploaded: { s3Key: string; originalFilename?: string | null; contentType: string; sizeBytes?: number | null },
  fields: Partial<PhotoMeta> & { width?: number | null; height?: number | null; sizeBytes?: number | null },
  albumId?: string | null,
): Promise<string> {
  const client = getClient();
  const { data, errors } = await client.models.homePhoto.create({
    s3key: uploaded.s3Key,
    originalFilename: uploaded.originalFilename,
    contentType: uploaded.contentType,
    ...fields,
    sizeBytes: fields.sizeBytes ?? uploaded.sizeBytes,
  });
  if (errors?.length || !data) throw new Error(errors?.[0]?.message ?? "Couldn't register the photo");
  if (albumId) await client.models.homeAlbumPhoto.create({ albumId, photoId: data.id, sortOrder: 0 });
  return data.id;
}

/**
 * Pick photos (camera or library), upload each and create its homePhoto
 * row (plus the album join when `albumId` is given), like the web's
 * PhotoUploader. Returns how many were added; failures are reported once.
 */
export async function pickAndUploadPhotos(source: "camera" | "library", opts: { albumId?: string; onProgress?: (done: number, total: number) => void } = {}): Promise<number> {
  const perm = source === "camera" ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    Alert.alert(source === "camera" ? "Camera permission needed" : "Photo library permission needed");
    return 0;
  }
  const pickerOpts: ImagePicker.ImagePickerOptions = {
    mediaTypes: ["images"],
    quality: 0.9,
    exif: true,
    ...(source === "library" ? { allowsMultipleSelection: true, selectionLimit: 30 } : {}),
  };
  const res = source === "camera" ? await ImagePicker.launchCameraAsync(pickerOpts) : await ImagePicker.launchImageLibraryAsync(pickerOpts);
  if (res.canceled || !res.assets?.length) return 0;

  let added = 0;
  const errors: string[] = [];
  opts.onProgress?.(0, res.assets.length);
  for (const asset of res.assets) {
    try {
      const contentType = asset.mimeType ?? "image/jpeg";
      const uploaded = await uploadPhotoFile({ uri: asset.uri, contentType, filename: asset.fileName ?? undefined });
      const fromExif = photoFieldsFromExif(asset.exif as Record<string, unknown> | null);
      await registerPhoto(uploaded, { sizeBytes: asset.fileSize, width: asset.width || null, height: asset.height || null, ...fromExif }, opts.albumId);
      added++;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
    opts.onProgress?.(added + errors.length, res.assets.length);
  }
  if (errors.length) Alert.alert(`${errors.length} photo${errors.length === 1 ? "" : "s"} didn't upload`, errors[0]);
  return added;
}
