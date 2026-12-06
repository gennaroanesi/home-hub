// What a photo's EXIF says about it (when it was taken, where, the camera),
// as homePhoto fields. Shared by every way a photo comes in: the web
// uploader and the phone's share sheet read the file with ExifReader and
// pass its tags here (the phone's own picker gets EXIF from the OS instead:
// photoFieldsFromExif, mobile/lib/photos-upload.ts).

import { parseExifDate } from "./photos";

/* eslint-disable @typescript-eslint/no-explicit-any */

// Slim EXIF down to a small JSON object before storing. ExifReader's full
// output is huge (often 100+ KB) because it includes embedded thumbnails
// and per-tag metadata, which blows past AppSync's 256 KB resolver limit.
// We only keep tags that are actually useful for display/filtering.
const EXIF_KEEP_FIELDS: string[] = [
  "DateTimeOriginal",
  "OffsetTimeOriginal",
  "Make",
  "Model",
  "LensModel",
  "FocalLength",
  "FNumber",
  "ExposureTime",
  "ISOSpeedRatings",
  "Orientation",
  "GPSLatitude",
  "GPSLongitude",
  "GPSLatitudeRef",
  "GPSLongitudeRef",
  "GPSAltitude",
];

export function slimExif(raw: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const key of EXIF_KEEP_FIELDS) {
    const tag = raw[key];
    if (tag && typeof tag === "object" && "description" in tag) {
      out[key] = String(tag.description);
    }
  }
  return out;
}

export interface ExifGps {
  latitude: number | null;
  longitude: number | null;
  altitude: number | null;
}

// Extract decimal-degree GPS coordinates from ExifReader output. ExifReader
// provides a friendly `description` field that's already in decimal degrees,
// but it's always positive — the sign comes from GPSLatitudeRef ("N"/"S")
// and GPSLongitudeRef ("E"/"W").
export function extractGps(raw: any): ExifGps {
  const result: ExifGps = { latitude: null, longitude: null, altitude: null };
  if (!raw || typeof raw !== "object") return result;

  const latTag = raw.GPSLatitude;
  const lonTag = raw.GPSLongitude;
  const latRef = raw.GPSLatitudeRef?.value?.[0] ?? raw.GPSLatitudeRef?.description;
  const lonRef = raw.GPSLongitudeRef?.value?.[0] ?? raw.GPSLongitudeRef?.description;

  if (latTag?.description !== undefined) {
    const num = parseFloat(String(latTag.description));
    if (!Number.isNaN(num)) {
      result.latitude = latRef === "S" ? -Math.abs(num) : Math.abs(num);
    }
  }
  if (lonTag?.description !== undefined) {
    const num = parseFloat(String(lonTag.description));
    if (!Number.isNaN(num)) {
      result.longitude = lonRef === "W" ? -Math.abs(num) : Math.abs(num);
    }
  }
  const altTag = raw.GPSAltitude;
  if (altTag?.description !== undefined) {
    const num = parseFloat(String(altTag.description));
    if (!Number.isNaN(num)) result.altitude = num;
  }

  return result;
}

const tagNumber = (tag: any): number | null => {
  const v = Array.isArray(tag?.value) ? tag.value[0] : tag?.value;
  const n = typeof v === "number" ? v : parseInt(String(tag?.description ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export interface PhotoMeta extends ExifGps {
  takenAt: string | null;
  exifData: string | null;
  width: number | null;
  height: number | null;
}

/** ExifReader tags → the homePhoto fields they fill. Empty tags give all nulls. */
export function photoMetaFromExif(tags: any): PhotoMeta {
  const gps = extractGps(tags);
  const slim = slimExif(tags);
  return {
    takenAt: parseExifDate(tags?.DateTimeOriginal?.description, parseInt(tags?.OffsetTimeOriginal?.description ?? "0", 10)),
    ...gps,
    exifData: Object.keys(slim).length ? JSON.stringify(slim) : null,
    width: tagNumber(tags?.PixelXDimension) ?? tagNumber(tags?.["Image Width"]),
    height: tagNumber(tags?.PixelYDimension) ?? tagNumber(tags?.["Image Height"]),
  };
}
