// Wardrobe helpers shared by the /wardrobe page, the outfit-suggester
// Lambda, Janet, and the closet import script. Pure — no I/O.

import { originalPhotoUrl, photoUrl } from "./image-loader";

export const WARDROBE_STATUSES = ["KEEP", "NEW", "TAILOR", "RETIRE", "WISHLIST"] as const;
export type WardrobeStatus = (typeof WARDROBE_STATUSES)[number];

export const WARDROBE_STATUS_LABELS: Record<WardrobeStatus, string> = {
  KEEP: "Keep",
  NEW: "New with tags",
  TAILOR: "Tailor",
  RETIRE: "Retire",
  WISHLIST: "Wishlist",
};

export const FORMALITIES = ["ATHLETIC", "CASUAL", "SMART_CASUAL", "OFFICE", "DRESSY"] as const;
export type Formality = (typeof FORMALITIES)[number];
export const FORMALITY_LABELS: Record<Formality, string> = {
  ATHLETIC: "Athletic",
  CASUAL: "Casual",
  SMART_CASUAL: "Smart casual",
  OFFICE: "Office",
  DRESSY: "Dressy",
};

export const SEASONS = ["ALL", "WARM", "COLD"] as const;
export type Season = (typeof SEASONS)[number];
export const SEASON_LABELS: Record<Season, string> = { ALL: "All year", WARM: "Warm weather", COLD: "Cold weather" };

// Used when a person has no profile yet.
export const DEFAULT_CATEGORIES = ["Tops", "Knitwear", "Pants", "Outerwear", "Shoes", "Accessories"];

// Offered in the profile editor; anything else can be typed in.
export const CATEGORY_PRESETS = [
  "Tops",
  "Tees",
  "Shirts",
  "Blouses",
  "Knitwear",
  "Pants",
  "Jeans",
  "Skirts",
  "Shorts",
  "Dresses",
  "Outerwear",
  "Suits",
  "Shoes",
  "Bags",
  "Accessories",
  "Jewelry",
  "Activewear",
  "Golf",
  "Swim",
  "Loungewear",
];

export interface WardrobeItemLike {
  id: string;
  category?: string | null;
  name?: string | null;
  brand?: string | null;
  color?: string | null;
  colorHex?: string | null;
  fabric?: string | null;
  fit?: string | null;
  size?: string | null;
  status?: string | null;
  season?: string | null;
  formality?: string | null;
  notes?: string | null;
  imageKeys?: (string | null)[] | null;
  lastWornOn?: string | null;
  quantity?: number | null;
}

/** Identical copies owned; missing or bad values count as one. */
export function quantityOf(item: { quantity?: number | null }): number {
  const q = item.quantity;
  return q != null && Number.isFinite(q) && q >= 1 ? Math.floor(q) : 1;
}

/**
 * The person's ordered categories, plus any category an item uses that the
 * profile doesn't list. Sub-categories are "Parent: Child" (like finance's);
 * a sub-category's parent is always in the list, ahead of it.
 */
export function categoriesFor(
  profileCategories: (string | null)[] | null | undefined,
  items: { category?: string | null }[],
): string[] {
  const base = (profileCategories ?? []).filter((c): c is string => !!c && !!c.trim()).map(normalizeCategory);
  const list = base.length ? [...base] : [...DEFAULT_CATEGORIES];
  for (const it of items) {
    const c = it.category?.trim();
    if (c && !list.some((x) => sameCategory(x, c))) list.push(normalizeCategory(c));
  }
  return categoryTree(list).flatMap((t) => [t.name, ...t.subs]);
}

// ── Sub-categories: "Parent: Child" ──────────────────────────────────────
// An item's category is the whole path ("Tops: Polos"); a plain "Tops" item
// sits in Tops without a sub-category. One level deep.

export const CATEGORY_SEP = ": ";

/** "Tops:Polos" / " tops :  Polos " → "tops: Polos" (spacing only; case is kept). */
export function normalizeCategory(c: string): string {
  const i = c.indexOf(":");
  if (i < 0) return c.trim();
  const parent = c.slice(0, i).trim();
  const child = c.slice(i + 1).trim();
  return child ? `${parent}${CATEGORY_SEP}${child}` : parent;
}

export function sameCategory(a: string | null | undefined, b: string | null | undefined): boolean {
  return normalizeCategory(a ?? "").toLowerCase() === normalizeCategory(b ?? "").toLowerCase();
}

/** "Tops: Polos" → "Tops"; "Tops" → "Tops". */
export function topCategory(c: string | null | undefined): string {
  const n = normalizeCategory(c ?? "");
  const i = n.indexOf(CATEGORY_SEP);
  return i < 0 ? n : n.slice(0, i);
}

/** "Tops: Polos" → "Polos"; "Tops" → "Tops". */
export function categoryLeaf(c: string | null | undefined): string {
  const n = normalizeCategory(c ?? "");
  const i = n.indexOf(CATEGORY_SEP);
  return i < 0 ? n : n.slice(i + CATEGORY_SEP.length);
}

export function isSubCategory(c: string | null | undefined): boolean {
  return normalizeCategory(c ?? "").includes(CATEGORY_SEP);
}

/** True when an item's category is `filter` or one of its sub-categories ("Tops" covers "Tops: Polos"). */
export function inCategory(itemCategory: string | null | undefined, filter: string | null | undefined): boolean {
  if (!filter) return true;
  const c = normalizeCategory(itemCategory ?? "").toLowerCase();
  const f = normalizeCategory(filter).toLowerCase();
  return c === f || c.startsWith(f + CATEGORY_SEP.toLowerCase());
}

export interface CategoryNode {
  name: string; // top-level name
  subs: string[]; // full paths, in order
}

/** A typed category in the person's own spelling: theirs when they have it, else under their parent's spelling ("tops:polos" → "Tops: polos"). */
export function canonicalCategory(list: string[], typed: string): string {
  const c = normalizeCategory(typed);
  const same = list.find((x) => sameCategory(x, c));
  if (same) return normalizeCategory(same);
  if (!isSubCategory(c)) return c;
  const parent = list.find((x) => sameCategory(x, topCategory(c)));
  return parent ? `${topCategory(parent)}${CATEGORY_SEP}${categoryLeaf(c)}` : c;
}

/** Top-level categories in order of first appearance, each with its sub-categories (a sub's parent is added when missing). */
export function categoryTree(list: string[]): CategoryNode[] {
  const out: CategoryNode[] = [];
  const find = (name: string) => out.find((t) => sameCategory(t.name, name));
  for (const raw of list) {
    const c = normalizeCategory(raw);
    if (!c) continue;
    const top = topCategory(c);
    let node = find(top);
    if (!node) out.push((node = { name: top, subs: [] }));
    if (isSubCategory(c) && !node.subs.some((s) => sameCategory(s, c))) node.subs.push(`${node.name}${CATEGORY_SEP}${categoryLeaf(c)}`);
  }
  return out;
}

/**
 * Sorts category paths the way the closet lists them (the person's
 * configured order, `categories`): each top-level category, then its
 * sub-categories in their order; ones the list doesn't have go after the
 * listed ones of their level, alphabetically.
 */
export function compareCategories(categories: string[]): (a: string, b: string) => number {
  const tree = categoryTree(categories);
  const rank = (c: string): [number, number, string] => {
    const n = normalizeCategory(c);
    const top = topCategory(n);
    const ti = tree.findIndex((t) => sameCategory(t.name, top));
    const node = tree[ti];
    const si = !isSubCategory(n) ? -1 : (node?.subs.findIndex((x) => sameCategory(x, n)) ?? -1);
    return [ti < 0 ? tree.length : ti, !isSubCategory(n) ? 0 : si < 0 ? 1 + (node?.subs.length ?? 0) : 1 + si, n.toLowerCase()];
  };
  return (a, b) => {
    const [x, y] = [rank(a), rank(b)];
    if (x[0] !== y[0]) return x[0] - y[0];
    // Two unlisted top-level categories: alphabetically.
    if (x[0] === tree.length) {
      const t = topCategory(x[2]).localeCompare(topCategory(y[2]));
      if (t) return t;
    }
    return x[1] - y[1] || x[2].localeCompare(y[2]);
  };
}

/** Pieces by name, then brand (the order inside a category group). */
export function compareByName(a: { name?: string | null; brand?: string | null }, b: { name?: string | null; brand?: string | null }): number {
  return (a.name ?? "").localeCompare(b.name ?? "", undefined, { sensitivity: "base" }) || (a.brand ?? "").localeCompare(b.brand ?? "");
}

/**
 * A top-level category's pieces split by sub-category, for the closet: the
 * ones filed straight under it first (heading null), then each sub-category
 * in order, then any the profile doesn't list. Without sub-categories, one part.
 */
export function subCategoryParts<T extends { category?: string | null }>(top: string, list: T[], tree: CategoryNode[]): [string | null, T[]][] {
  const subs = tree.find((t) => sameCategory(t.name, top))?.subs ?? [];
  const extra = Array.from(new Set(list.map((i) => normalizeCategory(i.category ?? "")).filter((c) => isSubCategory(c) && !subs.some((s) => sameCategory(s, c)))));
  const all = [...subs, ...extra];
  if (!all.length) return [[null, list]];
  const plain = list.filter((i) => !all.some((sub) => sameCategory(i.category, sub)));
  const parts: [string | null, T[]][] = plain.length ? [[null, plain]] : [];
  for (const sub of all) {
    const l = list.filter((i) => sameCategory(i.category, sub));
    if (l.length) parts.push([sub, l]);
  }
  return parts;
}

// ── Editing the category list (closet settings, web and phone) ──────────

const flattenTree = (t: CategoryNode[]) => t.flatMap((n) => [n.name, ...n.subs]);

/** Adds a category ("Tops: Polos" adds the sub-category, and Tops when it's missing). */
export function addCategory(list: string[], c: string): string[] {
  const v = normalizeCategory(c);
  if (!v || list.some((x) => sameCategory(x, v))) return list;
  return flattenTree(categoryTree([...list, v]));
}

/** Removes a category; a top-level one goes with its sub-categories. */
export function removeCategory(list: string[], c: string): string[] {
  const sub = isSubCategory(c);
  return list.filter((x) => (sub ? !sameCategory(x, c) : !sameCategory(topCategory(x), c)));
}

function swapAt<T>(list: T[], i: number, d: number): T[] {
  const j = i + d;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const n = list.slice();
  [n[i], n[j]] = [n[j], n[i]];
  return n;
}

/** Moves a top-level category (with its sub-categories) up (-1) or down (1). */
export function moveTopCategory(list: string[], top: string, d: -1 | 1): string[] {
  const tree = categoryTree(list);
  return flattenTree(swapAt(tree, tree.findIndex((t) => sameCategory(t.name, top)), d));
}

/** Moves a sub-category up or down among its siblings. */
export function moveSubCategory(list: string[], sub: string, d: -1 | 1): string[] {
  return flattenTree(categoryTree(list).map((t) => (sameCategory(t.name, topCategory(sub)) ? { ...t, subs: swapAt(t.subs, t.subs.findIndex((x) => sameCategory(x, sub)), d) } : t)));
}

/**
 * What a rename typed in the settings means. For a sub-category a plain
 * name renames it in place ("Polos" → "Golf polos" stays under Tops); a
 * "Parent: Child" (or, for a top-level one, any name) moves it.
 */
export function planCategoryRename(from: string, typed: string): { to: string } | { error: string } | null {
  let to = normalizeCategory(typed);
  if (!to || sameCategory(to, from)) return null;
  if (isSubCategory(from) && !typed.includes(":")) to = `${topCategory(from)}${CATEGORY_SEP}${to}`;
  if (!isSubCategory(from) && sameCategory(topCategory(to), from)) return { error: `Can't move ${from} inside itself` };
  return { to };
}

/** The list after a rename, in tree order. */
export function applyCategoryRename(list: string[], from: string, to: string): string[] {
  return flattenTree(categoryTree(renameInList(list, from, to)));
}

/** The category after renaming `from` to `to` (moving its sub-categories with it); null when it isn't affected. */
export function renamedCategory(c: string | null | undefined, from: string, to: string): string | null {
  if (!c || !inCategory(c, from)) return null;
  const n = normalizeCategory(c);
  const rest = n.slice(normalizeCategory(from).length);
  const target = normalizeCategory(to);
  // A parent moved under another one ("Overshirts" → "Tops: Overshirts")
  // can't keep sub-categories two deep: its pieces all go to the new one.
  if (rest && isSubCategory(target)) return target;
  return target + rest;
}

/** A profile's category list after a rename: renamed in place, duplicates dropped. */
export function renameInList(list: string[], from: string, to: string): string[] {
  const out: string[] = [];
  for (const c of list) {
    const next = renamedCategory(c, from, to) ?? c;
    if (!out.some((x) => sameCategory(x, next))) out.push(next);
  }
  return out;
}

export function imagesOf(item: { imageKeys?: (string | null)[] | null }): string[] {
  return (item.imageKeys ?? []).filter((k): k is string => !!k);
}

export function mainImage(item: { imageKeys?: (string | null)[] | null }): string | null {
  return imagesOf(item)[0] ?? null;
}

/** Every field of a wardrobe item, as served to Janet and the Muse API. */
export interface WardrobeItemApi {
  id: string;
  category: string | null;
  name: string | null;
  brand: string | null;
  color: string | null;
  colorHex: string | null;
  size: string | null;
  fabric: string | null;
  fit: string | null;
  styleCode: string | null;
  status: string;
  season: string | null;
  formality: string | null;
  price: number | null;
  quantity: number; // identical copies owned
  url: string | null;
  notes: string | null;
  lastWornOn: string | null;
  photoUrl: string | null; // main photo, resized
  photoUrls: string[]; // every photo, full size, main first
  createdAt: string | null;
  updatedAt: string | null;
}

export function wardrobeItemForApi(
  i: WardrobeItemLike & {
    styleCode?: string | null;
    price?: number | null;
    url?: string | null;
    createdAt?: string | null;
    updatedAt?: string | null;
  },
): WardrobeItemApi {
  const keys = imagesOf(i);
  return {
    id: i.id,
    category: i.category ?? null,
    name: i.name ?? null,
    brand: i.brand ?? null,
    color: i.color ?? null,
    colorHex: i.colorHex ?? null,
    size: i.size ?? null,
    fabric: i.fabric ?? null,
    fit: i.fit ?? null,
    styleCode: i.styleCode ?? null,
    status: i.status ?? "KEEP",
    season: i.season ?? null,
    formality: i.formality ?? null,
    price: i.price ?? null,
    quantity: quantityOf(i),
    url: i.url ?? null,
    notes: i.notes ?? null,
    lastWornOn: i.lastWornOn ?? null,
    photoUrl: keys[0] ? photoUrl(keys[0], 800) : null,
    photoUrls: keys.map(originalPhotoUrl),
    createdAt: i.createdAt ?? null,
    updatedAt: i.updatedAt ?? null,
  };
}

/** Splits a trailing "(×4)" or "(x4)" count off a name, as older imports wrote it. */
export function splitNameQuantity(name: string): { name: string; quantity: number | null } {
  const m = /^(.*?)\s*\(\s*[×x]\s*(\d+)\s*\)\s*$/i.exec(name);
  if (!m || Number(m[2]) < 1) return { name, quantity: null };
  return { name: m[1], quantity: Number(m[2]) };
}

/** Moves imageKeys[index] to the front (the main photo). */
export function makeMain(keys: string[], index: number): string[] {
  if (index <= 0 || index >= keys.length) return keys.slice();
  const next = keys.slice();
  const [k] = next.splice(index, 1);
  next.unshift(k);
  return next;
}

/** Same ids, any order (a try-on image only describes the exact set of pieces it was rendered from). */
export function sameIdSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** Owned and wearable today: what the suggester may pick from. */
export function isWearable(item: { status?: string | null }): boolean {
  const s = item.status ?? "KEEP";
  return s === "KEEP" || s === "NEW" || s === "TAILOR";
}

export function isWishlist(item: { status?: string | null }): boolean {
  return item.status === "WISHLIST";
}

/**
 * Every word must appear somewhere in the haystack: "navy wool" matches a
 * navy merino-wool sweater, not just the literal phrase.
 */
export function matchesSearch(q: string, parts: (string | null | undefined)[]): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = parts.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Closet filters (web /wardrobe query string, mobile chips). "OWNED" = wearing; "" = everything. */
export interface ClosetFilter {
  category: string;
  status: WardrobeStatus | "OWNED" | "";
  inLook: "" | "YES" | "NO";
  search: string;
}

/** Item ids used by at least one of the looks. */
export function itemIdsInLooks(looks: { itemIds?: (string | null)[] | null }[]): Set<string> {
  return new Set(looks.flatMap((l) => (l.itemIds ?? []).filter((x): x is string => !!x)));
}

export function filterCloset<T extends WardrobeItemLike & { styleCode?: string | null }>(
  items: T[],
  f: ClosetFilter,
  inLooks: Set<string>,
): T[] {
  return items.filter((i) => {
    if (f.category && !inCategory(i.category, f.category)) return false;
    const s = i.status ?? "KEEP";
    if (f.status === "OWNED" && (s === "WISHLIST" || s === "RETIRE")) return false;
    if (f.status && f.status !== "OWNED" && s !== f.status) return false;
    if (f.inLook === "YES" && !inLooks.has(i.id)) return false;
    if (f.inLook === "NO" && inLooks.has(i.id)) return false;
    return matchesSearch(f.search, [i.name, i.brand, i.color, i.fabric, i.fit, i.size, i.styleCode, i.notes, i.category]);
  });
}

/** Header counts: owned (not wishlist / retired), on the wishlist, with a photo. */
export function closetCounts(items: WardrobeItemLike[]): { owned: number; wish: number; photos: number } {
  return {
    owned: items.filter((i) => i.status !== "WISHLIST" && i.status !== "RETIRE").length,
    wish: items.filter((i) => i.status === "WISHLIST").length,
    photos: items.filter((i) => mainImage(i)).length,
  };
}

export interface LookLike {
  title?: string | null;
  occasion?: string | null;
  palette?: string | null;
  note?: string | null;
  stylingInstructions?: string | null;
  previewImageKey?: string | null;
  itemIds?: (string | null)[] | null;
}

/**
 * Occasion chips for saved looks: distinct occasions, case-insensitive,
 * shown with the first spelling seen, most used first. Keys are lowercased.
 */
export function lookOccasions(looks: LookLike[]): [string, { label: string; count: number }][] {
  const m = new Map<string, { label: string; count: number }>();
  for (const l of looks) {
    const o = l.occasion?.trim();
    if (!o) continue;
    const k = o.toLowerCase();
    const e = m.get(k);
    if (e) e.count++;
    else m.set(k, { label: o, count: 1 });
  }
  return Array.from(m.entries()).sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label));
}

/** Saved-look filters: occasion key (lowercased), has a try-on, and words across the look and its pieces. */
export function filterLooks<L extends LookLike>(
  looks: L[],
  f: { occasion: string; tryOn: boolean; search: string },
  byId: Map<string, WardrobeItemLike>,
): L[] {
  return looks.filter((l) => {
    if (f.occasion && (l.occasion ?? "").trim().toLowerCase() !== f.occasion) return false;
    if (f.tryOn && !l.previewImageKey) return false;
    const pieces = (l.itemIds ?? []).map((id) => (id ? byId.get(id) : undefined));
    return matchesSearch(f.search, [
      l.title,
      l.occasion,
      l.palette,
      l.note,
      l.stylingInstructions,
      ...pieces.flatMap((p) => (p ? [p.brand, p.name, p.color, p.category] : [])),
    ]);
  });
}

/** Closet order inside a category: brand, then name. */
export function compareClosetItems(a: WardrobeItemLike, b: WardrobeItemLike): number {
  return (a.brand ?? "").localeCompare(b.brand ?? "") || (a.name ?? "").localeCompare(b.name ?? "");
}

/** Item ids worn on or after `sinceYmd` (inclusive), newest first, deduped. */
export function recentlyWorn(
  wears: { date: string; itemIds?: (string | null)[] | null }[],
  sinceYmd: string,
): string[] {
  const out: string[] = [];
  for (const w of [...wears].sort((a, b) => b.date.localeCompare(a.date))) {
    if (w.date < sinceYmd) continue;
    for (const id of w.itemIds ?? []) if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** YYYY-MM-DD for `when` in `tz`. */
export function ymdInTz(when: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(when);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Minutes `tz` is ahead of UTC at instant `when` (Chicago in winter → -360). */
export function tzOffsetMinutes(when: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(when);
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return Math.round((asUtc - when.getTime()) / 60000);
}

/** UTC instants bounding the local day `ymd` in `tz`: [start, end). */
export function dayBoundsUtc(ymd: string, tz: string): { start: Date; end: Date } {
  const noon = new Date(`${ymd}T12:00:00Z`);
  const off = tzOffsetMinutes(noon, tz);
  const start = new Date(Date.parse(`${ymd}T00:00:00Z`) - off * 60000);
  const end = new Date(start.getTime() + 24 * 3600 * 1000);
  return { start, end };
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-");
}

/** Rough light/dark check for drawing text on a swatch. */
export function isDarkHex(hex: string | null | undefined): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return false;
  const v = parseInt(m[1], 16);
  const r = (v >> 16) & 255,
    g = (v >> 8) & 255,
    b = v & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
}
