"use client";

// Inventory + wishlist (the wishlist doubles as the private baby registry).
//
// Items come from and are saved through the inventory ops (list_inventory,
// manage_inventory_item, …, lib/ops/inventory-items.ts), the same ones the
// phone and Janet use: they join each item's detail fields (clothing,
// consumable, firearm, ammo, filament, instrument, photography, electronic:
// lib/inventory-details.ts), keep firearms and ammo to their owner, and
// restock low consumables. The add / edit form's detail section is
// generated from the same spec. docs/inventory-specialized.md.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { useRouter } from "next/router";
import { Autocomplete, AutocompleteItem, Spinner, addToast } from "@heroui/react";
import { Button } from "@heroui/button";
import { Input, Textarea } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter } from "@heroui/modal";
import { FaBoxOpen, FaCamera, FaPlus, FaMinus, FaExternalLinkAlt, FaFolderOpen, FaLock } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { DateInput } from "@/components/date-input";
import { CategoryManager } from "@/components/inventory/category-manager";
import { DetailFields } from "@/components/inventory/detail-fields";
import { AmmoPanel } from "@/components/inventory/ammo-panel";
import { CategoryPicker } from "@/components/inventory/category-picker";
import { InventoryOverview, type Overview, type OverviewPick } from "@/components/inventory/overview";
import { householdMembers } from "@/lib/household";
import { babyProfileFor } from "@/lib/pregnancy";
import { listAllPages } from "@/lib/list-all";
import { callOp } from "@/lib/ops-client";
import { ReceiptPicker } from "@/components/inventory/receipt-picker";
import type { OpOutput } from "@/lib/ops/registry";
import {
  ACQUIRED_VIA_LABELS,
  INVENTORY_STATUSES,
  INVENTORY_STATUS_LABELS,
  PRIORITY_LABELS,
  categoryAndDescendants,
  categoryMatches,
  categoryTree,
  formatUsd,
  parentItemOptions,
  wishlistSummary,
  type CategoryNode,
  type InventoryStatus,
} from "@/lib/inventory";
import { DETAIL_SPECS, detailSpec, type DetailType } from "@/lib/inventory-details";
import { roomLabel } from "@/lib/floorplan";
import { originalPhotoUrl, photoUrl } from "@/lib/image-loader";
import type { Schema } from "@/amplify/data/resource";
import { SearchSelect } from "@/components/search-select";
import { setUrlQuery, useUrlState } from "@/components/use-url-state";
import { ShareLinkButton } from "@/components/share-link";
import { loginHref } from "@/lib/login-redirect";
import { NotesField } from "@/components/notes-field";

const client = generateClient<Schema>({ authMode: "userPool" });

type Item = OpOutput<"list_inventory">["items"][number];
type ItemName = OpOutput<"list_inventory_names">["items"][number];
type ListOut = OpOutput<"list_inventory">;
/** The rows loaded so far for one set of filters, and the totals for all of them. */
type ItemPage = Pick<ListOut, "count" | "nextOffset" | "spent" | "wishlist" | "categoryCounts" | "detailTypes"> & { key: string; items: Item[] };

const PAGE_SIZE = 100;

/** `value`, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Calls `onVisible` when this scrolls into view (the next page). */
function LoadMore({ onVisible, left, busy }: { onVisible: () => void; left: number; busy: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onVisible);
  cb.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && cb.current(), { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className="flex justify-center py-4">
      <Button size="sm" variant="flat" isLoading={busy} onPress={() => cb.current()}>
        Show more ({left} left)
      </Button>
    </div>
  );
}
type Person = Schema["homePerson"]["type"];
type Pregnancy = Schema["homePregnancy"]["type"];
type Category = Schema["homeInventoryCategory"]["type"];
type ShoppingList = Schema["homeShoppingList"]["type"];
type Room = Schema["homeRoom"]["type"];
type Pet = Schema["homePet"]["type"];
type Floor = Schema["homeFloor"]["type"];

interface RoomOption {
  key: string;
  label: string; // "Primary bedroom › Closet"
  floor: string;
}

type Tab = "DRAFT" | "OWNED" | "WISHLIST" | "PAST";
// Drafts (from Janet's photo intake) only get a tab while there are some.
const TABS: { key: Tab; label: string }[] = [
  { key: "DRAFT", label: "Drafts" },
  { key: "OWNED", label: "Owned" },
  { key: "WISHLIST", label: "Wishlist" },
  { key: "PAST", label: "Sold / given away" },
];

// Owner filter / picker keys: "" = all (filter only), "household",
// "baby:<pregnancyId>", "pet:<petId>", or a homePerson id. The ops take
// the same keys as ownerName.
const HOUSEHOLD = "household";
const babyKey = (pregnancyId: string) => `baby:${pregnancyId}`;
const petKey = (petId: string) => `pet:${petId}`;

function ownerKeyOf(i: Item): string {
  if (i.pregnancyId) return babyKey(i.pregnancyId);
  if (i.petId) return petKey(i.petId);
  return i.ownerPersonId ?? HOUSEHOLD;
}

const PET_EMOJI: Record<string, string> = { DOG: "🐶", CAT: "🐱" };

function todayYmd(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const failed = (title: string, error: string) => addToast({ title, description: error, color: "danger" });

// ── Page ─────────────────────────────────────────────────────────────────

export default function InventoryPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  // The first view is the overview (get_inventory_overview: counts and
  // totals worked out on the server). A drilled-in list is one page of
  // list_inventory at a time, filtered and sorted on the server, which also
  // sends the totals for everything that matches. Pickers that need every
  // item (installed on, the category manager) use list_inventory_names.
  const [page, setPage] = useState<ItemPage | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [names, setNames] = useState<ItemName[] | null>(null);
  const items = page?.items ?? [];
  const [categories, setCategories] = useState<Category[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [pregnancies, setPregnancies] = useState<Pregnancy[]>([]);
  const [lists, setLists] = useState<ShoppingList[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [pets, setPets] = useState<Pet[]>([]);
  const [floors, setFloors] = useState<Floor[]>([]);
  // Where you are lives in the URL (refresh / share): ?tab ?category ?owner ?roomId ?q ?low ?item
  const [roomFilter, setRoomFilter] = useUrlState("roomId");
  const [defaultRoom, setDefaultRoom] = useState("");
  const [version, setVersion] = useState(0);

  const [tabRaw, setTabRaw] = useUrlState("tab", "OWNED");
  const tab = (TABS.some((t) => t.key === tabRaw) ? tabRaw : "OWNED") as Tab;
  const setTab = (t: Tab, opts?: { push?: boolean }) => setTabRaw(t, opts);
  const [category, setCategory] = useUrlState("category");
  const [owner, setOwner] = useUrlState("owner");
  const [search, setSearch] = useUrlState("q");
  const [lowRaw, setLowRaw] = useUrlState("low");
  const lowOnly = lowRaw === "1";
  const setLowOnly = (on: boolean) => setLowRaw(on ? "1" : null);
  const [itemParam, setItemParam] = useUrlState("item");
  const restoredItem = useRef(false);
  const [overview, setOverview] = useState<Overview | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [managerOpen, setManagerOpen] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        await getCurrentUser();
      } catch {
        router.push(loginHref());
        return;
      }
      await loadAll();
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Deep links from the map: ?roomId=… filters to that room (and its
  // closets, via the URL state above); &new=1 opens "Add item" with the
  // room preselected.
  useEffect(() => {
    if (!router.isReady || router.query.new !== "1") return;
    setEditing(null);
    setDefaultRoom(roomFilter);
    setModalOpen(true);
    setUrlQuery({ new: null });
  }, [router.isReady, router.query.new]); // eslint-disable-line react-hooks/exhaustive-deps

  // ?item=… (a refresh, or a shared link) opens that item.
  useEffect(() => {
    if (restoredItem.current || !router.isReady) return;
    restoredItem.current = true;
    if (!itemParam) return;
    void callOp(client, "get_inventory_item", { itemId: itemParam }).then((r) => {
      if ("error" in r) {
        setItemParam(null);
        addToast({ title: "That item isn't here", description: "It may have been deleted, or belongs to someone else.", color: "warning" });
        return;
      }
      setEditing(r.result.item);
      setModalOpen(true);
    });
  }, [router.isReady]); // eslint-disable-line react-hooks/exhaustive-deps

  function openItem(it: Item) {
    setEditing(it);
    setModalOpen(true);
    setItemParam(it.id);
  }

  async function loadOverview() {
    const ov = await callOp(client, "get_inventory_overview", {});
    if ("error" in ov) throw new Error(ov.error);
    setOverview(ov.result);
    return ov.result;
  }

  async function loadNames() {
    const r = await callOp(client, "list_inventory_names", {});
    if (!("error" in r)) setNames(r.result.items);
  }

  /**
   * One page of the list for `key` (the filters, pageQuery). offset 0
   * replaces the list; a later page is appended. `limit` lets a reload keep
   * as many rows as were showing. A reply for filters no longer shown is dropped.
   */
  async function loadPage(key: string, offset: number, limit = PAGE_SIZE) {
    pageKeyRef.current = key;
    setPageLoading(true);
    try {
      const r = await callOp(client, "list_inventory", { ...JSON.parse(key), offset, limit });
      if (pageKeyRef.current !== key) return;
      if ("error" in r) throw new Error(r.error);
      const res = r.result;
      setPage((prev) => ({
        key,
        items: offset > 0 && prev?.key === key ? [...prev.items, ...res.items] : res.items,
        count: res.count,
        nextOffset: res.nextOffset,
        spent: res.spent,
        wishlist: res.wishlist,
        categoryCounts: res.categoryCounts,
        detailTypes: res.detailTypes,
      }));
      setVersion((v) => v + 1);
    } catch (err) {
      console.error("Failed to load inventory items:", err);
      addToast({ title: "Couldn't load the items", color: "danger" });
    } finally {
      if (pageKeyRef.current === key) setPageLoading(false);
    }
  }

  /** After a change: the overview, the rows showing, and the names if they're in. */
  async function reload() {
    await Promise.all([
      loadOverview().catch(() => null),
      page ? loadPage(page.key, 0, Math.max(PAGE_SIZE, page.items.length)) : null,
      names ? loadNames() : null,
    ]);
  }

  async function loadAll() {
    try {
      // Rooms/floors are optional: an older amplify_outputs.json (before
      // the house map was deployed) simply doesn't have those models.
      const models = client.models as Partial<typeof client.models>;
      const [ov, ppl, preg, sl, rm, fl, cat] = await Promise.all([
        loadOverview().catch((err) => {
          console.error("Failed to load the inventory overview:", err);
          return null;
        }),
        listAllPages<Person>(client.models.homePerson),
        listAllPages<Pregnancy>(client.models.homePregnancy),
        listAllPages<ShoppingList>(client.models.homeShoppingList),
        models.homeRoom ? listAllPages<Room>(models.homeRoom) : Promise.resolve([] as Room[]),
        models.homeFloor ? listAllPages<Floor>(models.homeFloor) : Promise.resolve([] as Floor[]),
        models.homeInventoryCategory ? listAllPages<Category>(models.homeInventoryCategory) : Promise.resolve([] as Category[]),
      ]);
      listAllPages<Pet>(client.models.homePet).then(setPets, () => setPets([]));
      setCategories(cat);
      setRooms(rm);
      setFloors(fl);
      // Drafts waiting: start there, unless the URL already says where to be.
      if ((ov?.statusCounts.DRAFT ?? 0) > 0 && !new URLSearchParams(window.location.search).has("tab")) setTab("DRAFT");
      setPeople(ppl);
      setPregnancies(preg);
      setLists(sl.filter((l) => !l.isArchived).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)));
    } catch (err) {
      console.error("Failed to load inventory:", err);
      addToast({ title: "Couldn't load inventory", color: "danger" });
    } finally {
      setLoading(false);
    }
  }

  // Owner options: household, the baby on the way, household members,
  // then anyone else who already owns something (e.g. a kid).
  // Who owns something (owned or wished for), from the overview.
  const ownerKeys = useMemo(() => new Set((overview?.owners ?? []).map((o) => o.key)), [overview]);
  const ownerOptions = useMemo(() => {
    const opts: { key: string; label: string }[] = [{ key: HOUSEHOLD, label: "Household (shared)" }];
    // The baby on the way, until the baby has its own profile (then the
    // baby is a household member below, lib/pregnancy.ts babyProfileFor);
    // still listed while items sit on the pregnancy.
    for (const p of pregnancies.filter((p) => p.status === "ACTIVE")) {
      if (!babyProfileFor(p, people) || ownerKeys.has(babyKey(p.id))) opts.push({ key: babyKey(p.id), label: "👶 Baby on the way" });
    }
    const members = householdMembers(people);
    const others = people.filter((p) => ownerKeys.has(p.id) && !members.includes(p));
    for (const p of [...members, ...others]) {
      opts.push({ key: p.id, label: `${p.emoji ? `${p.emoji} ` : ""}${p.name}` });
    }
    // Pets: active ones, plus any retired pet that still owns something.
    for (const p of pets.filter((p) => p.active !== false || ownerKeys.has(petKey(p.id)))) {
      opts.push({ key: petKey(p.id), label: `${PET_EMOJI[p.species ?? ""] ?? "🐾"} ${p.name}` });
    }
    // Items linked to a pregnancy that's no longer active still need a label.
    for (const p of pregnancies.filter((p) => p.status !== "ACTIVE")) {
      if (ownerKeys.has(babyKey(p.id))) opts.push({ key: babyKey(p.id), label: "👶 Baby (past pregnancy)" });
    }
    return opts;
  }, [people, pregnancies, pets, ownerKeys]);

  const ownerLabel = (i: Item) => ownerOptions.find((o) => o.key === ownerKeyOf(i))?.label ?? i.owner;

  // Rooms by floor, then name, labelled "Room › Closet".
  const roomOptions = useMemo<RoomOption[]>(() => {
    const byId = new Map(rooms.map((r) => [r.id, r]));
    const floorOf = new Map(floors.map((f) => [f.id, f]));
    return rooms
      .map((r) => ({ key: r.id, label: roomLabel(r, byId), floor: floorOf.get(r.floorId)?.name ?? "", level: floorOf.get(r.floorId)?.level ?? 0 }))
      .sort((a, b) => a.level - b.level || a.label.localeCompare(b.label))
      .map(({ key, label, floor }) => ({ key, label, floor }));
  }, [rooms, floors]);

  const categoryNodes = useMemo(() => categoryTree(categories), [categories]);

  // Groups in the order the server sends them (category tree order);
  // a header counts every match in it, not just the rows loaded so far.
  const grouped = useMemo(() => {
    const groups = new Map<string, Item[]>();
    for (const i of items) {
      const k = i.categoryId && categoryNodes.some((n) => n.category.id === i.categoryId) ? i.categoryId : "";
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(i);
    }
    return Array.from(groups.entries()).map(([id, rows]) => ({
      id,
      label: categoryNodes.find((n) => n.category.id === id)?.path ?? "Uncategorized",
      rows,
      total: page?.categoryCounts[id || "none"] ?? rows.length,
    }));
  }, [items, categoryNodes, page]);

  // Everything on this tab (from the overview), to tell "nothing here" from "nothing matches".
  const tabTotal = tab === "OWNED" ? (overview?.owned.count ?? 0) : (overview?.statusCounts[tab] ?? 0);
  const wish = { count: 0, estimatedTotal: 0, mustHaveTotal: 0, unpriced: 0, ...(page?.wishlist ?? {}) } as ReturnType<typeof wishlistSummary>;
  const spent = page?.spent ?? 0;
  const lowCount = overview?.lowStock ?? 0;
  const hasAmmo = !!page?.detailTypes.includes("AMMO");
  // Nothing picked yet: the overview instead of every item.
  const browsing = tab === "OWNED" && !category && !owner && !roomFilter && !lowOnly && !search.trim() && !!overview;
  const filtered = tab === "OWNED" && !browsing;

  // The list's filters, as list_inventory takes them; typing waits a moment.
  const debouncedSearch = useDebounced(search.trim(), 300);
  const pageQuery = useMemo(
    () =>
      JSON.stringify({
        status: tab,
        ...(category ? { categoryId: category } : {}),
        ...(roomFilter ? { roomId: roomFilter } : {}),
        ...(owner ? { ownerName: owner } : {}),
        ...(lowOnly ? { lowStockOnly: true } : {}),
        ...(debouncedSearch ? { query: debouncedSearch } : {}),
      }),
    [tab, category, roomFilter, owner, lowOnly, debouncedSearch],
  );
  const pageKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (loading || browsing || page?.key === pageQuery) return;
    // Drafts are reviewed all at once: one page holds them all.
    void loadPage(pageQuery, 0, tab === "DRAFT" ? 1000 : PAGE_SIZE);
  }, [loading, browsing, pageQuery]); // eslint-disable-line react-hooks/exhaustive-deps
  const listReady = !!page && page.key === pageQuery;
  const loadMore = () => {
    if (page && page.nextOffset != null && !pageLoading) void loadPage(page.key, page.nextOffset);
  };

  // The form's "installed on" picker and the category manager need every item, by name.
  useEffect(() => {
    if ((modalOpen || managerOpen) && !names) void loadNames();
  }, [modalOpen, managerOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const subcategories = useMemo(() => {
    if (!category || category === "none" || !page) return [];
    return categoryNodes
      .filter((n) => n.category.parentId === category)
      .map((n) => {
        const ids = categoryAndDescendants(n.category.id, categories);
        const count = Object.entries(page.categoryCounts).reduce((sum, [id, c]) => sum + (ids.has(id) ? c : 0), 0);
        return { id: n.category.id, name: n.category.name, n: count };
      })
      .filter((c) => c.n > 0);
  }, [category, categoryNodes, categories, page]);
  const parentCategory = category && category !== "none" ? categoryNodes.find((n) => n.category.id === category)?.category.parentId : null;

  function clearFilters() {
    setUrlQuery({ category: null, owner: null, roomId: null, low: null, q: null });
  }

  // From the overview: a new history entry, so Back returns to it.
  function pick(p: OverviewPick) {
    const patch: Record<string, string | null> = { category: null, owner: null, roomId: null, low: null, q: null };
    if (p.kind === "category") patch.category = p.key;
    else if (p.kind === "room") patch.roomId = p.key;
    else if (p.kind === "owner") patch.owner = p.key;
    else if (p.key === "LOW") {
      patch.tab = null;
      patch.low = "1";
    } else patch.tab = p.key === "OWNED" ? null : p.key;
    setUrlQuery(patch, { push: true });
  }

  function upsertLocal(item: Item) {
    setPage((prev) => (prev ? { ...prev, items: prev.items.map((i) => (i.id === item.id ? item : i)) } : prev));
    void loadOverview().catch(() => null);
  }

  async function adjustQuantity(item: Item, delta: number) {
    const r = await callOp(client, "adjust_inventory_quantity", { itemId: item.id, delta });
    if ("error" in r) return failed("Update failed", r.error);
    upsertLocal({ ...item, quantity: r.result.after, lowStock: r.result.restock?.lowStock ?? item.lowStock });
    if (r.result.restock?.addedToList) addToast({ title: `Running low: added to ${r.result.restock.addedToList}`, color: "warning" });
  }

  async function review(action: "approve" | "discard", list: Item[]) {
    if (action === "discard" && list.length > 1 && !confirm(`Discard ${list.length} drafts?`)) return;
    const r = await callOp(client, "review_inventory_drafts", { action, itemIds: list.map((i) => i.id) });
    if ("error" in r) return failed("Couldn't update drafts", r.error);
    const n = action === "approve" ? r.result.approved : r.result.discarded;
    addToast({ title: `${action === "approve" ? "Approved" : "Discarded"} ${n} item${n === 1 ? "" : "s"}`, color: action === "approve" ? "success" : "default" });
    await reload();
  }

  async function markOwned(item: Item) {
    const r = await callOp(client, "manage_inventory_item", { action: "mark_owned", itemId: item.id });
    if ("error" in r) return failed("Update failed", r.error);
    if (r.result.item) upsertLocal(r.result.item);
    addToast({ title: `${item.name} moved to Owned`, description: "Edit it to record a gift or the actual price.", color: "success" });
  }

  async function addToShoppingList(item: Item) {
    const r = await callOp(client, "restock_inventory_item", { itemId: item.id });
    if ("error" in r) return failed("Couldn't add to list", r.error);
    const { addedToList, alreadyOnList } = r.result.restock ?? {};
    addToast({ title: alreadyOnList ? "Already on the shopping list" : `Added to ${addedToList}`, color: alreadyOnList ? "default" : "success" });
  }

  function openNew() {
    setEditing(null);
    setDefaultRoom(roomFilter);
    setModalOpen(true);
  }

  return (
    <DefaultLayout>
      <div className="max-w-6xl mx-auto px-4 py-10">
        <div className="flex items-center justify-between gap-2 mb-6">
          <div className="flex items-center gap-2">
            <FaBoxOpen className="text-default-500" />
            <h1 className="text-2xl font-bold">Inventory</h1>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="flat" startContent={<FaFolderOpen />} onPress={() => setManagerOpen(true)}>
              Categories
            </Button>
            <Button size="sm" color="primary" startContent={<FaPlus />} onPress={openNew}>
              Add item
            </Button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-2 mb-4">
          {TABS.map((t) => {
            const count = t.key === "OWNED" ? (overview?.owned.count ?? 0) : (overview?.statusCounts[t.key] ?? 0);
            if (t.key === "DRAFT" && count === 0 && tab !== "DRAFT") return null;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key, { push: true })}
                className={`px-3 py-1 rounded-full text-sm ${
                  tab === t.key ? "bg-primary text-primary-foreground" : t.key === "DRAFT" ? "bg-warning-100 text-warning-700" : "bg-default-100 text-default-600"
                }`}
              >
                {t.label} <span className="opacity-70">{count}</span>
              </button>
            );
          })}
          {lowCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setTab("OWNED");
                setLowOnly(!lowOnly);
              }}
              className={`px-3 py-1 rounded-full text-sm ${lowOnly ? "bg-warning text-warning-foreground" : "bg-warning-100 text-warning-700"}`}
            >
              {lowCount} running low
            </button>
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-col sm:flex-row gap-2 mb-6">
          <Input
            size="sm"
            aria-label="Search"
            placeholder="Search name, brand, size, color, caliber, part number…"
            value={search}
            onValueChange={setSearch}
            isClearable
            onClear={() => setSearch("")}
          />
          <CategoryPicker
            size="sm"
            placeholder="All categories"
            categories={categories}
            value={category}
            onChange={setCategory}
            extra={[{ key: "none", label: "Uncategorized" }]}
            className="sm:max-w-[220px]"
          />
          <Select size="sm" aria-label="Owner" placeholder="Everyone" selectedKeys={owner ? [owner] : []} onChange={(e) => setOwner(e.target.value)} className="sm:max-w-[200px]">
            {ownerOptions.map((o) => (
              <SelectItem key={o.key}>{o.label}</SelectItem>
            ))}
          </Select>
          {roomOptions.length > 0 && (
            <SearchSelect
              size="sm"
              aria-label="Room"
              placeholder="Any room"
              value={roomFilter}
              onChange={(v) => setRoomFilter(v)}
              className="sm:max-w-[220px]"
              options={[...roomOptions.map((o) => ({ key: o.key, label: o.label, detail: o.floor })), { key: "none", label: "No room" }]}
            />
          )}
        </div>

        {filtered && (
          <div className="mb-6 flex flex-wrap items-center gap-2">
            <button type="button" onClick={clearFilters} className="text-sm text-primary hover:underline">
              ← Overview
            </button>
            {parentCategory && (
              <button type="button" onClick={() => setCategory(parentCategory, { push: true })} className="text-sm text-primary hover:underline">
                ← {categoryNodes.find((n) => n.category.id === parentCategory)?.category.name}
              </button>
            )}
            {subcategories.map((c) => (
              <button key={c.id} type="button" onClick={() => setCategory(c.id, { push: true })} className="px-3 py-1 rounded-full text-sm bg-default-100 text-default-600 hover:bg-default-200">
                {c.name} <span className="opacity-70">{c.n}</span>
              </button>
            ))}
          </div>
        )}

        {/* Totals */}
        {!loading && tab === "DRAFT" && items.length > 0 && (
          <div className="mb-6 flex flex-wrap items-center gap-2 rounded-md border border-warning-200 bg-warning-50 px-3 py-2">
            <p className="text-sm text-warning-800 flex-1 min-w-[200px]">
              {items.length} item{items.length === 1 ? "" : "s"} identified by Janet — check them, then approve. Drafts don&apos;t count in totals, the map or low-stock refills.
            </p>
            <Button size="sm" color="success" variant="flat" onPress={() => review("approve", items)}>
              Approve all
            </Button>
            <Button size="sm" color="danger" variant="light" onPress={() => review("discard", items)}>
              Discard all
            </Button>
          </div>
        )}
        {!loading && tab === "WISHLIST" && wish.count > 0 && (
          <div className="mb-6 grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Stat label="Items" value={String(wish.count)} />
            <Stat label="Estimated" value={formatUsd(wish.estimatedTotal)} />
            <Stat label="Must-haves" value={formatUsd(wish.mustHaveTotal)} />
            <Stat label="No price yet" value={String(wish.unpriced)} muted={wish.unpriced === 0} />
          </div>
        )}
        {!loading && filtered && hasAmmo && <AmmoPanel client={client} version={version} onChanged={() => void reload()} />}
        {!loading && filtered && spent > 0 && (
          <p className="mb-6 text-sm text-default-500">
            Spent on what&apos;s shown: <span className="font-semibold text-foreground">{formatUsd(spent)}</span>{" "}
            <span className="text-default-400">(gifts and hand-me-downs excluded)</span>
          </p>
        )}

        {loading || (!browsing && !listReady) ? (
          <div className="flex justify-center py-12">
            <Spinner label="Loading inventory..." />
          </div>
        ) : browsing ? (
          <InventoryOverview
            overview={overview!}
            onPick={pick}
            onOpenItem={(id) => {
              const it = overview?.recent.find((i) => i.id === id);
              if (it) openItem(it as Item);
            }}
          />
        ) : grouped.length === 0 ? (
          <div className="text-center py-12 text-default-400">
            <p>{tabTotal === 0 ? `Nothing here yet.` : "No items match these filters."}</p>
            {tabTotal === 0 && <p className="text-sm mt-1">Add items here, or tell Janet — “add a stroller to the baby wishlist, about $400”.</p>}
          </div>
        ) : (
          <div className="space-y-8">
            {grouped.map(({ id, label, rows, total }) => (
              <section key={id}>
                <h2 className="text-xs font-medium uppercase tracking-wider text-default-400 mb-2">
                  {label} · {total}
                </h2>
                <div className="divide-y divide-default-100 border border-default-200 rounded-md bg-default-50">
                  {rows.map((i) => (
                    <ItemRow
                      key={i.id}
                      item={i}
                      ownerLabel={ownerLabel(i)}
                      onEdit={() => openItem(i)}
                      onAdjust={(d) => adjustQuantity(i, d)}
                      onMarkOwned={() => markOwned(i)}
                      onApprove={() => review("approve", [i])}
                      onDiscard={() => review("discard", [i])}
                      onAddToList={() => addToShoppingList(i)}
                    />
                  ))}
                </div>
              </section>
            ))}
            {page && page.nextOffset != null && <LoadMore onVisible={loadMore} left={page.count - page.items.length} busy={pageLoading} />}
          </div>
        )}
      </div>

      <ItemModal
        isOpen={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setItemParam(null);
        }}
        editing={editing}
        items={names ?? []}
        defaultStatus={tab === "WISHLIST" ? "WISHLIST" : "OWNED"}
        defaultCategory={category === "none" ? "" : category}
        categoryNodes={categoryNodes}
        onCategoryCreated={(c) => setCategories((prev) => [...prev, c as Category])}
        defaultOwner={owner || HOUSEHOLD}
        ownerOptions={ownerOptions}
        roomOptions={roomOptions}
        defaultRoom={defaultRoom}
        lists={lists}
        onSaved={() => void reload()}
      />
      <CategoryManager isOpen={managerOpen} onClose={() => setManagerOpen(false)} client={client} categories={categories}
        items={names ?? []}
        onChanged={async () => {
          await loadAll();
          await reload();
        }}
      />
    </DefaultLayout>
  );
}

function Stat({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="border border-default-200 rounded-md px-3 py-2 bg-default-50">
      <p className="text-[11px] uppercase tracking-wider text-default-400">{label}</p>
      <p className={`text-lg font-semibold ${muted ? "text-default-400" : "text-foreground"}`}>{value}</p>
    </div>
  );
}

// ── Row ──────────────────────────────────────────────────────────────────

function ItemRow({
  item,
  ownerLabel,
  onEdit,
  onAdjust,
  onMarkOwned,
  onAddToList,
  onApprove,
  onDiscard,
}: {
  item: Item;
  ownerLabel: string;
  onEdit: () => void;
  onAdjust: (delta: number) => void;
  onMarkOwned: () => void;
  onApprove: () => void;
  onDiscard: () => void;
  onAddToList: () => void;
}) {
  const consumable = item.detailType === "CONSUMABLE";
  const qty = item.quantity ?? 1;
  const price = item.status === "WISHLIST" ? item.estimatedPrice : item.pricePaid;

  const chips: string[] = [];
  if (item.summary && !consumable) chips.push(item.summary);
  if (item.brand) chips.push(item.brand);
  if (item.parentName) chips.push(`on ${item.parentName}`);
  if (item.partCount) chips.push(`${item.partCount} part${item.partCount === 1 ? "" : "s"}`);
  if (item.acquiredVia && item.acquiredVia !== "PURCHASED") {
    const via = ACQUIRED_VIA_LABELS[item.acquiredVia as keyof typeof ACQUIRED_VIA_LABELS] ?? item.acquiredVia;
    chips.push(item.giftFrom ? `${via} from ${item.giftFrom}` : via);
  }
  for (const t of item.tags) chips.push(`#${t}`);

  return (
    <div className="flex items-center gap-3 px-3 py-2">
      {item.imageKeys[0] ? (
        <button type="button" onClick={onEdit} className="shrink-0" aria-label="Open photo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photoUrl(item.imageKeys[0], 96)} alt="" loading="lazy" className="w-10 h-10 rounded object-cover bg-default-100" />
        </button>
      ) : null}
      <button type="button" onClick={onEdit} className="flex-1 min-w-0 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-foreground truncate">{item.name}</span>
          {item.private && <FaLock size={10} className="text-default-400" title="Only you can see this" />}
          {item.status === "WISHLIST" && item.priority === "MUST_HAVE" && <span className="text-[10px] px-1.5 py-0.5 rounded bg-primary-100 text-primary-700">Must have</span>}
          {item.lowStock && <span className="text-[10px] px-1.5 py-0.5 rounded bg-warning-100 text-warning-700">Low</span>}
          {item.url && (
            <a href={item.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="text-default-400 hover:text-primary" aria-label="Open link">
              <FaExternalLinkAlt size={10} />
            </a>
          )}
        </div>
        <p className="text-xs text-default-500 truncate">
          {[ownerLabel, ...chips, [item.room, item.location].filter(Boolean).join(": ")].filter(Boolean).join(" · ")}
          {item.status === "WISHLIST" && item.neededBy && ` · by ${item.neededBy}`}
        </p>
      </button>

      {consumable && item.status === "OWNED" ? (
        <div className="flex items-center gap-1 shrink-0">
          <Button isIconOnly size="sm" variant="light" aria-label="One less" onPress={() => onAdjust(-1)}>
            <FaMinus size={10} />
          </Button>
          <span className="text-sm w-12 text-center tabular-nums">
            {qty}
            {item.details?.unit ? <span className="text-[10px] text-default-400 block leading-none">{String(item.details.unit)}</span> : null}
          </span>
          <Button isIconOnly size="sm" variant="light" aria-label="One more" onPress={() => onAdjust(1)}>
            <FaPlus size={10} />
          </Button>
          {item.lowStock && (
            <Button size="sm" variant="flat" color="warning" onPress={onAddToList}>
              Add to list
            </Button>
          )}
        </div>
      ) : (
        qty > 1 && <span className="text-xs text-default-500 shrink-0">×{qty}</span>
      )}

      {price != null && (
        <span className="text-sm text-default-600 shrink-0 tabular-nums w-20 text-right">
          {item.status === "WISHLIST" && "~"}
          {formatUsd(price * Math.max(1, qty))}
        </span>
      )}

      {item.status === "WISHLIST" && (
        <Button size="sm" variant="flat" color="success" onPress={onMarkOwned} className="shrink-0">
          Got it
        </Button>
      )}
      {item.status === "DRAFT" && (
        <div className="flex gap-1 shrink-0">
          <Button size="sm" variant="flat" color="success" onPress={onApprove}>
            Approve
          </Button>
          <Button size="sm" variant="light" color="danger" onPress={onDiscard}>
            Discard
          </Button>
        </div>
      )}
    </div>
  );
}

// ── Add / edit modal ─────────────────────────────────────────────────────

function ItemModal({
  isOpen,
  onClose,
  editing,
  items,
  defaultStatus,
  defaultCategory,
  categoryNodes,
  defaultOwner,
  ownerOptions,
  roomOptions,
  defaultRoom,
  lists,
  onSaved,
  onCategoryCreated,
}: {
  isOpen: boolean;
  onClose: () => void;
  editing: Item | null;
  /** Every item by name, for "installed on" (list_inventory_names). */
  items: ItemName[];
  defaultStatus: InventoryStatus;
  defaultCategory: string;
  categoryNodes: CategoryNode<Category>[];
  defaultOwner: string;
  ownerOptions: { key: string; label: string }[];
  roomOptions: RoomOption[];
  defaultRoom: string;
  lists: ShoppingList[];
  onSaved: () => void;
  onCategoryCreated: (c: { id: string; name: string; parentId: string | null; detailType: string | null; sortOrder: number }) => void;
}) {
  const [f, setF] = useState<Record<string, string>>({});
  const [details, setDetails] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [photos, setPhotos] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  // What's installed on the item being edited.
  const [parts, setParts] = useState<Item[]>([]);
  useEffect(() => {
    setParts([]);
    if (!isOpen || !editing || !editing.partCount) return;
    void callOp(client, "get_inventory_item", { itemId: editing.id }).then((r) => !("error" in r) && setParts(r.result.parts));
  }, [isOpen, editing]);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // Presign → PUT straight to S3 (home/inventory/) → keep the key. The
  // item gets the keys on Save, so this works for new items too.
  async function uploadPhotos(files: FileList) {
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const contentType = file.type || "image/jpeg";
        const urlRes = await fetch("/api/documents/upload-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contentType, prefix: "inventory" }),
        });
        if (!urlRes.ok) {
          const err = await urlRes.json().catch(() => ({}));
          throw new Error(err.error ?? `Upload URL failed: ${urlRes.status}`);
        }
        const { uploadUrl, s3key } = await urlRes.json();
        const putRes = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: file });
        if (!putRes.ok) throw new Error(`Upload failed: ${putRes.status}`);
        setPhotos((prev) => [...prev, s3key]);
      }
    } catch (err: any) {
      addToast({ title: "Photo upload failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setUploading(false);
    }
  }
  const set = (k: string) => (v: string) => setF((prev) => ({ ...prev, [k]: v }));

  useEffect(() => {
    if (!isOpen) return;
    const e = editing;
    const s = (v: unknown) => (v == null ? "" : String(v));
    setPhotos(e?.imageKeys ?? []);
    setDetails(Object.fromEntries(Object.entries(e?.details ?? {}).map(([k, v]) => [k, s(v)])));
    setF({
      name: s(e?.name),
      categoryId: e ? s(e.categoryId) : defaultCategory,
      status: s(e?.status ?? defaultStatus),
      owner: e ? ownerKeyOf(e) : defaultOwner,
      roomId: e ? s(e.roomId) : defaultRoom,
      parentItemId: s(e?.parentItemId),
      brand: s(e?.brand),
      quantity: s(e?.quantity ?? 1),
      location: s(e?.location),
      tags: (e?.tags ?? []).join(", "),
      notes: s(e?.notes),
      url: s(e?.url),
      priority: s(e?.priority),
      neededBy: s(e?.neededBy),
      estimatedPrice: s(e?.estimatedPrice),
      acquiredVia: s(e?.acquiredVia),
      giftFrom: s(e?.giftFrom),
      vendor: s(e?.vendor),
      acquiredAt: s(e?.acquiredAt),
      pricePaid: s(e?.pricePaid),
      priceSold: s(e?.priceSold),
      invoiceId: s(e?.invoiceId),
    });
  }, [isOpen, editing, defaultStatus, defaultCategory, defaultOwner, defaultRoom]);

  const detailType = (categoryNodes.find((n) => n.category.id === f.categoryId)?.detailType ?? null) as DetailType | null;
  const isPrivate = !!detailSpec(detailType)?.private;
  const num = (k: string) => (f[k]?.trim() && !Number.isNaN(Number(f[k])) ? Number(f[k]) : null);
  // A part can go on anything else that's still around (not itself or its
  // own parts), same top-level category first (lib/inventory.ts).
  const parentOptions = useMemo(
    () => parentItemOptions(items, editing?.id, f.categoryId, categoryNodes.map((n) => n.category)),
    [items, editing, f.categoryId, categoryNodes],
  );

  async function save() {
    if (!f.name?.trim()) {
      addToast({ title: "Name is required", color: "warning" });
      return;
    }
    if (!f.categoryId && !editing) {
      addToast({ title: "Pick a category", color: "warning" });
      return;
    }
    setSaving(true);
    try {
      const status = f.status as Exclude<InventoryStatus, "DRAFT">;
      const r = await callOp(client, "manage_inventory_item", {
        action: editing ? "update" : "create",
        ...(editing ? { itemId: editing.id } : {}),
        name: f.name.trim(),
        categoryId: f.categoryId || null,
        ...(editing?.status === "DRAFT" && status === ("DRAFT" as string) ? {} : { status }),
        // Owner-only types always belong to whoever saves them.
        ...(isPrivate ? {} : { ownerName: f.owner || HOUSEHOLD }),
        roomId: f.roomId || null,
        partOf: f.parentItemId || "",
        imageKeys: photos,
        brand: f.brand,
        quantity: Math.max(0, Math.round(num("quantity") ?? 1)),
        location: f.location,
        tags: f.tags ? f.tags.split(",").map((t) => t.trim()).filter(Boolean) : [],
        notes: f.notes,
        url: f.url,
        priority: (f.priority || null) as "MUST_HAVE" | "NICE_TO_HAVE" | null,
        neededBy: f.neededBy,
        estimatedPrice: num("estimatedPrice"),
        acquiredVia: (f.acquiredVia || null) as "PURCHASED" | "GIFT" | "HAND_ME_DOWN" | null,
        giftFrom: f.giftFrom,
        vendor: f.vendor,
        acquiredAt: f.acquiredAt || (status === "OWNED" && editing?.status !== "OWNED" ? todayYmd() : ""),
        pricePaid: num("pricePaid"),
        priceSold: num("priceSold"),
        // Untouched on a wishlist item (the field isn't shown there).
        ...(status === "WISHLIST" ? {} : { invoiceId: f.invoiceId || null }),
        ...(detailType ? { details: Object.fromEntries(DETAIL_SPECS[detailType].fields.map((fl) => [fl.key, details[fl.key] ?? ""])) } : {}),
      });
      if ("error" in r) throw new Error(r.error);
      if (r.result.restock?.addedToList) addToast({ title: `Running low: added to ${r.result.restock.addedToList}`, color: "warning" });
      addToast({ title: editing ? "Saved" : "Item added", color: "success" });
      onSaved();
      onClose();
    } catch (err: any) {
      addToast({ title: "Save failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!editing || !confirm(`Delete "${editing.name}"?`)) return;
    setSaving(true);
    try {
      const r = await callOp(client, "manage_inventory_item", { action: "delete", itemId: editing.id });
      if ("error" in r) throw new Error(r.error);
      onSaved();
      onClose();
    } catch (err: any) {
      addToast({ title: "Delete failed", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  const status = f.status as InventoryStatus;
  const isWishlist = status === "WISHLIST";
  const quantityLabel = detailType === "AMMO" ? `Quantity (${(DETAIL_SPECS.AMMO.fields[1].optionLabels?.[details.unit ?? ""] ?? "units").toLowerCase()})` : detailType === "FILAMENT" ? "Spools" : "Quantity";

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex items-center gap-1 pr-10">
          {editing ? "Edit item" : "Add item"}
          {editing && <ShareLinkButton path={`/inventory?item=${editing.id}`} title={editing.name} />}
        </ModalHeader>
        <ModalBody className="gap-3">
          <Input label="Name" value={f.name ?? ""} onValueChange={set("name")} isRequired autoFocus={!editing} />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <CategoryPicker
              label="Category"
              placeholder="Search or create…"
              categories={categoryNodes.map((n) => n.category)}
              value={f.categoryId ?? ""}
              onChange={set("categoryId")}
              client={client}
              onCreated={onCategoryCreated}
              isRequired={!editing}
            />
            <Select label="Status" selectedKeys={f.status ? [f.status] : []} onChange={(e) => e.target.value && set("status")(e.target.value)}>
              {INVENTORY_STATUSES.filter((s) => s !== "DRAFT" || editing?.status === "DRAFT").map((s) => (
                <SelectItem key={s}>{INVENTORY_STATUS_LABELS[s]}</SelectItem>
              ))}
            </Select>
            {isPrivate ? (
              <Input label="Belongs to" value="You" isReadOnly startContent={<FaLock size={11} className="text-default-400" />} description="Only you can see it" />
            ) : (
              <Select label="Belongs to" selectedKeys={f.owner ? [f.owner] : []} onChange={(e) => e.target.value && set("owner")(e.target.value)}>
                {ownerOptions.map((o) => (
                  <SelectItem key={o.key}>{o.label}</SelectItem>
                ))}
              </Select>
            )}
          </div>

          {detailType && (
            <div>
              <p className="text-xs text-default-500 mb-1">{DETAIL_SPECS[detailType].label} details</p>
              <DetailFields type={detailType} values={details} onChange={(k, v) => setDetails((prev) => ({ ...prev, [k]: v }))} lists={lists} />
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <Input label="Brand" value={f.brand ?? ""} onValueChange={set("brand")} />
            <Input label={quantityLabel} type="number" min={0} value={f.quantity ?? ""} onValueChange={set("quantity")} />
          </div>
          {parentOptions.length > 0 && (
            // Type to search: the list is every item in the house.
            <Autocomplete
              label="Part of / installed on"
              placeholder="Nothing (a standalone item): type to search"
              selectedKey={f.parentItemId || null}
              onSelectionChange={(k) => set("parentItemId")(k ? String(k) : "")}
              defaultFilter={(text, input) => categoryMatches(text, input)}
              description="An optic on a rifle, pickups in a guitar: it shows on that item and adds to its value"
              listboxProps={{ emptyContent: "No item matches" }}
            >
              {parentOptions.map((i) => (
                <AutocompleteItem key={i.id} textValue={`${i.name}${i.category ? ` · ${i.category}` : ""}`}>
                  {i.name}
                  {i.category && <span className="text-default-400 text-xs"> · {i.category}</span>}
                </AutocompleteItem>
              ))}
            </Autocomplete>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {roomOptions.length > 0 ? (
              <SearchSelect
                label="Room"
                placeholder="Not set"
                value={f.roomId ?? ""}
                onChange={(v) => set("roomId")(v)}
                options={roomOptions.map((o) => ({ key: o.key, label: o.label, detail: o.floor }))}
              />
            ) : null}
            <Input
              label={roomOptions.length > 0 ? "Where in the room" : "Location"}
              placeholder={roomOptions.length > 0 ? "Over the closet, gray box" : "Nursery closet"}
              value={f.location ?? ""}
              onValueChange={set("location")}
            />
          </div>

          {isWishlist ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Input
                label="Estimated price"
                type="number"
                min={0}
                step="0.01"
                startContent={<span className="text-default-400 text-sm">$</span>}
                description="Per unit"
                value={f.estimatedPrice ?? ""}
                onValueChange={set("estimatedPrice")}
              />
              <Select label="Priority" selectedKeys={f.priority ? [f.priority] : []} onChange={(e) => set("priority")(e.target.value)}>
                {(Object.keys(PRIORITY_LABELS) as (keyof typeof PRIORITY_LABELS)[]).map((p) => (
                  <SelectItem key={p}>{PRIORITY_LABELS[p]}</SelectItem>
                ))}
              </Select>
              <DateInput label="Needed by" value={f.neededBy ?? ""} onChange={set("neededBy")} />
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <Select label="Got it as" selectedKeys={f.acquiredVia ? [f.acquiredVia] : []} onChange={(e) => set("acquiredVia")(e.target.value)}>
                {(Object.keys(ACQUIRED_VIA_LABELS) as (keyof typeof ACQUIRED_VIA_LABELS)[]).map((a) => (
                  <SelectItem key={a}>{ACQUIRED_VIA_LABELS[a]}</SelectItem>
                ))}
              </Select>
              {f.acquiredVia === "GIFT" || f.acquiredVia === "HAND_ME_DOWN" ? (
                <Input label="From" value={f.giftFrom ?? ""} onValueChange={set("giftFrom")} />
              ) : (
                <Input
                  label="Price paid"
                  type="number"
                  min={0}
                  step="0.01"
                  startContent={<span className="text-default-400 text-sm">$</span>}
                  description="Per unit"
                  value={f.pricePaid ?? ""}
                  onValueChange={set("pricePaid")}
                />
              )}
              <Input label="Store" value={f.vendor ?? ""} onValueChange={set("vendor")} />
              <DateInput label="Date" value={f.acquiredAt ?? ""} onChange={set("acquiredAt")} />
              <div className="col-span-2 sm:col-span-4">
                <ReceiptPicker value={f.invoiceId ?? ""} onChange={set("invoiceId")} vendor={f.vendor} />
              </div>
            </div>
          )}
          {status === "SOLD" && (
            <Input
              label="Sold for"
              type="number"
              min={0}
              step="0.01"
              startContent={<span className="text-default-400 text-sm">$</span>}
              value={f.priceSold ?? ""}
              onValueChange={set("priceSold")}
              className="sm:max-w-[200px]"
            />
          )}

          {editing && editing.partCount > 0 && (
            <div className="text-xs text-default-500">
              <p className="mb-1">Parts installed on it</p>
              <ul className="space-y-0.5">
                {parts.map((p) => (
                    <li key={p.id}>
                      {p.name}
                      {p.pricePaid != null && <span className="text-default-400"> · {formatUsd(p.pricePaid)}</span>}
                    </li>
                  ))}
              </ul>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <p className="text-xs text-default-500">Photos</p>
              <input
                ref={photoInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) void uploadPhotos(e.target.files);
                  e.target.value = ""; // picking the same file again still fires
                }}
              />
              <Button size="sm" variant="flat" startContent={<FaCamera size={11} />} isLoading={uploading} onPress={() => photoInputRef.current?.click()}>
                Add photo
              </Button>
            </div>
            {photos.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {photos.map((k) => (
                  <div key={k} className="relative">
                    <a href={originalPhotoUrl(k)} target="_blank" rel="noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photoUrl(k, 320)} alt="" className="h-28 rounded object-cover bg-default-100" />
                    </a>
                    <button
                      type="button"
                      onClick={() => setPhotos((prev) => prev.filter((x) => x !== k))}
                      className="absolute top-1 right-1 text-[10px] px-1.5 py-0.5 rounded bg-black/60 text-white"
                      aria-label="Remove photo from this item"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <Input label="Link" type="url" placeholder="https://" value={f.url ?? ""} onValueChange={set("url")} />
          <Input label="Tags" placeholder="nursery, feeding" value={f.tags ?? ""} onValueChange={set("tags")} />
          <NotesField value={f.notes ?? ""} onChange={set("notes")} minRows={2} />
        </ModalBody>
        <ModalFooter className="justify-between">
          <div>
            {editing && (
              <Button color="danger" variant="light" onPress={remove} isDisabled={saving}>
                Delete
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="light" onPress={onClose}>
              Cancel
            </Button>
            <Button color="primary" onPress={save} isLoading={saving}>
              Save
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
