// Editing several wardrobe pieces at once (web closet "Select", phone Closet
// "Select"): the form's draft → the `changes` update_wardrobe_items takes.
// A field left empty stays as it is on each piece. Pure, shared by both.

import {
  FORMALITY_LABELS,
  SEASON_LABELS,
  WARDROBE_STATUS_LABELS,
  type Formality,
  type Season,
  type WardrobeStatus,
} from "./wardrobe";

export const BULK_TEXT_FIELDS = ["brand", "color", "size", "fit", "fabric"] as const;
export type BulkTextField = (typeof BULK_TEXT_FIELDS)[number];
export const BULK_TEXT_LABELS: Record<BulkTextField, string> = { brand: "Brand", color: "Color", size: "Size", fit: "Fit", fabric: "Fabric" };

/** "" = leave as is; formality "NONE" clears it. */
export interface BulkEditDraft {
  category: string;
  status: WardrobeStatus | "";
  season: Season | "";
  formality: Formality | "NONE" | "";
  text: Partial<Record<BulkTextField, string>>;
}

export const EMPTY_BULK_DRAFT: BulkEditDraft = { category: "", status: "", season: "", formality: "", text: {} };

export type BulkChanges = Partial<{
  category: string;
  status: WardrobeStatus;
  season: Season;
  formality: Formality | null;
}> &
  Partial<Record<BulkTextField, string>>;

export function bulkChanges(d: BulkEditDraft): BulkChanges {
  const out: BulkChanges = {};
  if (d.category.trim()) out.category = d.category.trim();
  if (d.status) out.status = d.status;
  if (d.season) out.season = d.season;
  if (d.formality) out.formality = d.formality === "NONE" ? null : d.formality;
  for (const k of BULK_TEXT_FIELDS) {
    const v = d.text[k]?.trim();
    if (v) out[k] = v;
  }
  return out;
}

/** "Status: Retire · Category: Tops: Polos", for the confirmation toast. */
export function bulkChangesLabel(c: BulkChanges): string {
  const parts: string[] = [];
  if (c.category) parts.push(`Category: ${c.category}`);
  if (c.status) parts.push(`Status: ${WARDROBE_STATUS_LABELS[c.status]}`);
  if (c.season) parts.push(`Season: ${SEASON_LABELS[c.season]}`);
  if (c.formality !== undefined) parts.push(`Formality: ${c.formality ? FORMALITY_LABELS[c.formality] : "none"}`);
  for (const k of BULK_TEXT_FIELDS) if (c[k]) parts.push(`${BULK_TEXT_LABELS[k]}: ${c[k]}`);
  return parts.join(" · ");
}
