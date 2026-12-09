"use client";

// Per-person wardrobe: closet grid (with multi-photo items), saved looks,
// and the outfit suggester. Each household member has their own category
// list and style brief (homeWardrobeProfile). Separate from /inventory on
// purpose: clothing here carries styling data the suggester reasons over.
//
// Route: /wardrobe/<personId>/<closet|looks|suggest|trips>?<filters>, kept in sync
// with the page state (lib/wardrobe-route.ts) so refreshes and links land
// on the same view.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import { useRouter } from "next/router";
import { Spinner, addToast } from "@heroui/react";
import { Button } from "@heroui/button";
import { Input, Textarea } from "@heroui/input";
import { FaCog, FaMagic, FaPlus, FaSuitcase, FaTshirt } from "react-icons/fa";

import DefaultLayout from "@/layouts/default";
import { DateInput } from "@/components/date-input";
import { householdMembers } from "@/lib/household";
import { hasFeature } from "@/lib/person-features";
import { listAllPages } from "@/lib/list-all";
import { CATEGORY_PAGE, categoryPage, mergeItems, personItems, personLooks } from "@/lib/wardrobe-data";
import { resolveCurrentPerson } from "@/lib/current-person";
import {
  WARDROBE_STATUSES,
  WARDROBE_STATUS_LABELS,
  categoriesFor,
  categoryLeaf,
  categoryTree,
  closetCounts,
  compareClosetItems,
  filterCloset,
  filterLooks,
  inCategory,
  itemIdsInLooks,
  lookOccasions,
  subCategoryParts,
  topCategory,
} from "@/lib/wardrobe";
import { callOp } from "@/lib/ops-client";
import type { Schema } from "@/amplify/data/resource";
import {
  PhotoCarousel,
  StatusChip,
  Swatch,
  type WardrobeItem,
  type WardrobeLook,
  type WardrobeProfile,
} from "@/components/wardrobe/shared";
import { ItemModal } from "@/components/wardrobe/item-modal";
import { BulkEditModal } from "@/components/wardrobe/bulk-edit-modal";
import { bulkChangesLabel, type BulkChanges } from "@/lib/wardrobe-bulk";
import { LookModal, type LookDraft } from "@/components/wardrobe/look-modal";
import { ProfileModal } from "@/components/wardrobe/profile-modal";
import { TryOnPreview, type TryOnJob } from "@/components/wardrobe/try-on-preview";
import { LookCard } from "@/components/wardrobe/look-card";
import { TripPanel } from "@/components/wardrobe/trip-panel";
import { wardrobeTryOnAvailable, wardrobeTryOnSetupMessage } from "@/lib/wardrobe-capabilities";
import { loginHref } from "@/lib/login-redirect";
import { setUrlQuery } from "@/components/use-url-state";
import {
  DEFAULT_WARDROBE_ROUTE,
  parseWardrobeRoute,
  wardrobeHref,
  type StatusFilter,
  type WardrobeRoute,
  type WardrobeView as View,
} from "@/lib/wardrobe-route";

const client = generateClient<Schema>({ authMode: "userPool" });

type Person = Schema["homePerson"]["type"];

function routeFromRouter(query: Record<string, string | string[] | undefined>): WardrobeRoute {
  const slug = query.slug;
  return parseWardrobeRoute(Array.isArray(slug) ? slug : slug ? [slug] : [], query);
}

interface Suggestion {
  previewImageKey?: string | null;
  tryOnJobId?: string | null;
  stylingInstructions?: string | null;
  generationBrief?: string | null;
  title: string;
  palette?: string | null;
  occasion?: string | null;
  itemIds?: (string | null)[] | null;
  why?: string | null;
  wishlistItemIds?: (string | null)[] | null;
}

function todayYmd(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function WardrobePage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [people, setPeople] = useState<Person[]>([]);
  const [personId, setPersonId] = useState("");
  const [profiles, setProfiles] = useState<WardrobeProfile[]>([]);
  // The current person's closet, loaded in pieces: each category's first
  // page, then more of a category (catNext holds where it left off) or all of
  // it at once (complete). Views that need the whole closet load it all.
  const [items, setItems] = useState<WardrobeItem[]>([]);
  const [looks, setLooks] = useState<WardrobeLook[]>([]);
  const [closetLoading, setClosetLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [catNext, setCatNext] = useState<Record<string, string | null>>({});
  const [catBusy, setCatBusy] = useState<string | null>(null);
  const [allBusy, setAllBusy] = useState(false);
  const closetFor = useRef(""); // the person the latest closet load is for

  const [view, setView] = useState<View>(DEFAULT_WARDROBE_ROUTE.view);
  const [category, setCategory] = useState(DEFAULT_WARDROBE_ROUTE.category);
  const [status, setStatus] = useState<StatusFilter>(DEFAULT_WARDROBE_ROUTE.status);
  const [search, setSearch] = useState(DEFAULT_WARDROBE_ROUTE.search);
  const [inLook, setInLook] = useState(DEFAULT_WARDROBE_ROUTE.inLook);
  const [lookSearch, setLookSearch] = useState(DEFAULT_WARDROBE_ROUTE.lookSearch);
  const [lookOccasion, setLookOccasion] = useState(DEFAULT_WARDROBE_ROUTE.lookOccasion);
  const [lookTryOn, setLookTryOn] = useState(DEFAULT_WARDROBE_ROUTE.lookTryOn);
  const [tripId, setTripId] = useState(DEFAULT_WARDROBE_ROUTE.tripId);

  const [itemOpen, setItemOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<WardrobeItem | null>(null);
  const [lookOpen, setLookOpen] = useState(false);
  const [editingLook, setEditingLook] = useState<WardrobeLook | null>(null);
  const [lookDraft, setLookDraft] = useState<LookDraft | null>(null);
  // Set while saving a trip look, so the trip plan can pin the saved look.
  const afterLookSave = useRef<((saved?: WardrobeLook) => void) | null>(null);
  const [lookScope, setLookScope] = useState<{ label: string; itemIds: string[] } | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        await getCurrentUser();
      } catch {
        router.push(loginHref());
        return;
      }
      await loadBase();
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // URL -> state: on load (the query isn't ready on the first render of a
  // statically optimized page) and on back/forward. Skips URLs this page
  // just wrote itself.
  const lastHref = useRef("");
  const navKey = useRef(""); // "<personId>/<view>" currently in the URL
  useEffect(() => {
    if (!router.isReady || router.asPath === lastHref.current) return;
    const r = routeFromRouter(router.query);
    if (r.personId) setPersonId(r.personId);
    setView(r.view);
    setCategory(r.category);
    setStatus(r.status);
    setSearch(r.search);
    setInLook(r.inLook);
    setLookSearch(r.lookSearch);
    setLookOccasion(r.lookOccasion);
    setLookTryOn(r.lookTryOn);
    setTripId(r.tripId);
    navKey.current = r.personId ? `${r.personId}/${r.view}` : "";
  }, [router.isReady, router.asPath]); // eslint-disable-line react-hooks/exhaustive-deps

  // State -> URL. Switching person or view adds a history entry; filter and
  // search changes replace it (debounced so typing doesn't spam history).
  useEffect(() => {
    if (!router.isReady || !personId) return;
    const t = setTimeout(() => {
      const href = wardrobeHref({ personId, view, category, status, search, inLook, lookSearch, lookOccasion, lookTryOn, tripId });
      if (href === router.asPath) {
        lastHref.current = href;
        return;
      }
      const key = `${personId}/${view}`;
      const push = !!navKey.current && navKey.current !== key;
      navKey.current = key;
      lastHref.current = href;
      if (push) router.push(href, undefined, { shallow: true });
      else router.replace(href, undefined, { shallow: true });
    }, 250);
    return () => clearTimeout(t);
  }, [router.isReady, personId, view, category, status, search, inLook, lookSearch, lookOccasion, lookTryOn, tripId]); // eslint-disable-line react-hooks/exhaustive-deps

  // People and closet settings first; the closet itself loads per person below.
  async function loadBase() {
    try {
      const [ppl, prof, me] = await Promise.all([
        listAllPages<Person>(client.models.homePerson),
        listAllPages<WardrobeProfile>(client.models.homeWardrobeProfile),
        resolveCurrentPerson<Person>(client),
      ]);
      // Closets for household members with the Wardrobe feature (not a baby).
      const members = householdMembers(ppl).filter((p) => hasFeature(p, "WARDROBE"));
      setPeople(members.length ? members : ppl);
      setProfiles(prof);
      // Keep the person from the URL if they exist; a stale or mistyped id
      // falls back to the signed-in person.
      const known = (id: string) => !!id && (members.length ? members : ppl).some((p) => p.id === id);
      setPersonId((cur) => {
        if (known(cur)) return cur;
        const fromUrl = routeFromRouter(router.query).personId;
        return (known(fromUrl) ? fromUrl : "") || me?.id || members[0]?.id || "";
      });
    } catch (err) {
      console.error("Failed to load wardrobe:", err);
      addToast({ title: "Couldn't load the wardrobe", color: "danger" });
    } finally {
      setLoading(false);
    }
  }

  // A person's looks and the first page of each of their categories, in parallel.
  async function loadCloset(pid: string) {
    closetFor.current = pid;
    setItems([]);
    setLooks([]);
    setComplete(false);
    setCatNext({});
    setClosetLoading(true);
    const prof = profiles.find((p) => p.personId === pid);
    // One query per top-level category brings its sub-categories too.
    const cats = categoryTree(categoriesFor(prof?.categories, [])).map((t) => t.name);
    personLooks<WardrobeLook>(client, pid)
      .then((lk) => closetFor.current === pid && setLooks(lk))
      .catch((err) => console.error("Failed to load looks:", err));
    await Promise.all(
      cats.map(async (c) => {
        try {
          const page = await categoryPage<WardrobeItem>(client, pid, c);
          if (closetFor.current !== pid) return;
          setItems((have) => mergeItems(have, page.items));
          setCatNext((n) => ({ ...n, [c]: page.nextToken }));
        } catch (err) {
          console.error(`Failed to load ${c}:`, err);
          if (closetFor.current === pid) setCatNext((n) => ({ ...n, [c]: null }));
        }
      }),
    );
    if (closetFor.current === pid) setClosetLoading(false);
  }

  // The rest of one category.
  async function loadMore(c: string) {
    const pid = personId;
    setCatBusy(c);
    try {
      const page = await categoryPage<WardrobeItem>(client, pid, c, catNext[c] ?? null, CATEGORY_PAGE * 3);
      if (closetFor.current !== pid) return;
      setItems((have) => mergeItems(have, page.items));
      setCatNext((n) => ({ ...n, [c]: page.nextToken }));
    } catch (err: any) {
      addToast({ title: `Couldn't load more ${c}`, description: err?.message, color: "danger" });
    } finally {
      setCatBusy(null);
    }
  }

  // The whole closet (and the looks again): for search and filters, the
  // looks / suggest / trip views, and after a change.
  async function loadEverything(pid = personId) {
    if (!pid) return;
    closetFor.current = pid;
    setAllBusy(true);
    try {
      const [it, lk] = await Promise.all([personItems<WardrobeItem>(client, pid), personLooks<WardrobeLook>(client, pid)]);
      if (closetFor.current !== pid) return;
      setItems(it);
      setLooks(lk);
      setCatNext({});
      setComplete(true);
    } catch (err: any) {
      addToast({ title: "Couldn't load the closet", description: err?.message, color: "danger" });
    } finally {
      if (closetFor.current === pid) {
        setAllBusy(false);
        setClosetLoading(false);
      }
    }
  }
  // After a change: the whole closet, and the closet settings (categories, reference photos).
  const loadAll = () => {
    listAllPages<WardrobeProfile>(client.models.homeWardrobeProfile)
      .then(setProfiles)
      .catch(() => {});
    return loadEverything();
  };

  // Search, filters and the other views work on the whole closet.
  const needsAll =
    view !== "CLOSET" ||
    !!search.trim() ||
    !!category ||
    !!inLook ||
    status !== DEFAULT_WARDROBE_ROUTE.status;

  // A person's closet: the first page of each category, or all of it when the view needs it.
  useEffect(() => {
    if (loading || !personId) return;
    if (needsAll) {
      setItems([]);
      setLooks([]);
      setComplete(false);
      setCatNext({});
      setClosetLoading(true);
      void loadEverything(personId);
    } else void loadCloset(personId);
  }, [personId, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Turning on a filter or another view once the first pages are in: load the rest.
  useEffect(() => {
    if (!loading && personId && needsAll && !complete && !allBusy && !closetLoading && closetFor.current === personId) void loadEverything(personId);
  }, [needsAll, complete, personId, loading, closetLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  const person = people.find((p) => p.id === personId) ?? null;
  const profile = profiles.find((p) => p.personId === personId) ?? null;
  const mine = useMemo(() => items.filter((i) => i.ownerPersonId === personId), [items, personId]);
  const myLooks = useMemo(
    () => looks.filter((l) => l.ownerPersonId === personId).sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)),
    [looks, personId],
  );
  const categories = useMemo(() => categoriesFor(profile?.categories, mine), [profile, mine]);
  const tree = useMemo(() => categoryTree(categories), [categories]);
  const openTop = category ? tree.find((t) => t.name.toLowerCase() === topCategory(category).toLowerCase()) ?? null : null;
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  // Pieces used by at least one of this person's saved looks.
  const inLooks = useMemo(() => itemIdsInLooks(myLooks), [myLooks]);

  const shown = filterCloset(mine, { category, status, inLook, search }, inLooks);

  // Occasion chips: distinct occasions across the looks, case-insensitive,
  // shown with the first spelling seen.
  const occasions = useMemo(() => lookOccasions(myLooks), [myLooks]);

  const shownLooks = filterLooks(myLooks, { occasion: lookOccasion, tryOn: lookTryOn, search: lookSearch }, byId);
  // A category with more to load stays listed (with its Load more) even when the loaded pieces are all filtered out.
  const groups = tree.map((t) => [t.name, shown.filter((i) => inCategory(i.category, t.name))] as const).filter(([c, l]) => l.length || (!complete && catNext[c]));
  const countIn = (c: string) => mine.filter((i) => inCategory(i.category, c)).length;

  // Picking pieces to edit (move, status, season…) or delete together.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const toggleSelected = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
    setBulkOpen(false);
  }
  async function applyBulk(changes: BulkChanges) {
    if (!person || !selected.size) return;
    setMoving(true);
    try {
      const r = await callOp(client, "update_wardrobe_items", { personId: person.id, itemIds: [...selected], changes });
      if ("error" in r) throw new Error(r.error);
      addToast({ title: `Updated ${r.result.updated} piece${r.result.updated === 1 ? "" : "s"}`, description: bulkChangesLabel(changes), color: "success" });
      stopSelecting();
      await loadAll();
    } catch (err: any) {
      addToast({ title: "Couldn't update them", description: err?.message, color: "danger" });
    } finally {
      setMoving(false);
    }
  }
  async function deleteSelected() {
    const n = selected.size;
    if (!person || !n || !confirm(`Delete ${n} piece${n === 1 ? "" : "s"} and their photos? Looks and trip plans keep their other pieces.`)) return;
    setMoving(true);
    try {
      const r = await callOp(client, "delete_wardrobe_items", { itemIds: [...selected] });
      if ("error" in r) throw new Error(r.error);
      addToast({ title: `Deleted ${r.result.deleted} piece${r.result.deleted === 1 ? "" : "s"}`, color: "success" });
      stopSelecting();
      await loadAll();
    } catch (err: any) {
      addToast({ title: "Couldn't delete them", description: err?.message, color: "danger" });
    } finally {
      setMoving(false);
    }
  }

  function pickPerson(id: string) {
    setPersonId(id);
    setCategory("");
    stopSelecting();
    setInLook("");
    setLookOccasion("");
  }

  function openItem(it: WardrobeItem | null) {
    setEditingItem(it);
    setItemOpen(true);
    setUrlQuery({ item: it?.id ?? null });
  }

  // ?item=… (a shared link, or a refresh with an item open). Read once when
  // the router is ready: the closet route sync may rewrite the URL before
  // the items are in.
  const itemFromUrl = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!router.isReady || itemFromUrl.current !== undefined) return;
    itemFromUrl.current = typeof router.query.item === "string" ? router.query.item : null;
  }, [router.isReady, router.query.item]);
  useEffect(() => {
    const id = itemFromUrl.current;
    if (loading || closetLoading || !id) return;
    itemFromUrl.current = null;
    const it = items.find((i) => i.id === id);
    if (it) {
      openItem(it);
      return;
    }
    // Not in the pages loaded so far: fetch it on its own.
    client.models.homeWardrobeItem
      .get({ id })
      .then(({ data }) => {
        if (data) {
          setItems((have) => mergeItems(have, [data as WardrobeItem]));
          openItem(data as WardrobeItem);
        } else setUrlQuery({ item: null });
      })
      .catch(() => setUrlQuery({ item: null }));
  }, [loading, closetLoading, items]); // eslint-disable-line react-hooks/exhaustive-deps
  function openLook(
    l: WardrobeLook | null,
    draft: LookDraft | null = null,
    opts: { after?: (saved?: WardrobeLook) => void; scope?: { label: string; itemIds: string[] } } = {},
  ) {
    afterLookSave.current = opts.after ?? null;
    setLookScope(opts.scope ?? null);
    setEditingLook(l);
    setLookDraft(draft);
    setLookOpen(true);
  }

  async function woreToday(itemIds: string[], lookId?: string | null) {
    const date = todayYmd();
    try {
      const r = await client.models.homeWardrobeWear.create({ personId, date, itemIds, lookId: lookId ?? null });
      if (r.errors?.length) throw new Error(r.errors[0].message);
      await Promise.all(itemIds.map((id) => client.models.homeWardrobeItem.update({ id, lastWornOn: date })));
      addToast({ title: "Logged as worn today", color: "success" });
      loadAll();
    } catch (err: any) {
      addToast({ title: "Couldn't log it", description: err?.message ?? String(err), color: "danger" });
    }
  }

  const counts = closetCounts(mine);

  return (
    <DefaultLayout>
      <div className="max-w-6xl mx-auto px-4 py-6 sm:py-10">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
          <div className="flex items-center gap-2">
            <FaTshirt className="text-default-500" />
            <h1 className="text-2xl font-bold">Wardrobe</h1>
          </div>
          <div className="flex gap-2">
            {person && (
              <Button size="sm" variant="flat" startContent={<FaCog size={11} />} onPress={() => setProfileOpen(true)}>
                Closet settings
              </Button>
            )}
            {view === "LOOKS" ? (
              <Button size="sm" color="primary" startContent={<FaPlus />} onPress={() => openLook(null)} isDisabled={!person}>
                New look
              </Button>
            ) : (
              <Button size="sm" color="primary" startContent={<FaPlus />} onPress={() => openItem(null)} isDisabled={!person}>
                Add item
              </Button>
            )}
          </div>
        </div>

        {/* Person switcher */}
        <div className="flex flex-wrap gap-2 mb-4">
          {people.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => pickPerson(p.id)}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-sm border ${
                p.id === personId ? "border-primary bg-primary text-primary-foreground" : "border-default-200 bg-default-50 text-default-700"
              }`}
            >
              {p.emoji && <span>{p.emoji}</span>}
              {p.name}
            </button>
          ))}
        </div>

        {/* View tabs */}
        {/* The scroll wrapper is separate from the bordered row: the tabs'
            -mb-px overlap would otherwise count as vertical overflow and show
            a scrollbar. */}
        <div className="overflow-x-auto mb-5">
        <div className="flex gap-1 border-b border-default-200 w-max min-w-full">
          {(
            [
              ["CLOSET", complete ? `Closet · ${counts.owned}` : "Closet"],
              ["LOOKS", `Looks · ${myLooks.length}`],
              ["SUGGEST", "Suggest an outfit"],
              ["TRIPS", "Trip looks"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setView(k)}
              className={`shrink-0 whitespace-nowrap px-3 py-2 text-sm -mb-px border-b-2 ${view === k ? "border-primary text-foreground font-medium" : "border-transparent text-default-500"}`}
            >
              {k === "SUGGEST" && <FaMagic className="inline mr-1" size={11} />}
              {k === "TRIPS" && <FaSuitcase className="inline mr-1" size={11} />}
              {label}
            </button>
          ))}
        </div>
        </div>

        {loading ? (
          <div className="flex justify-center py-20">
            <Spinner />
          </div>
        ) : !person ? (
          <p className="text-default-500">No household members found.</p>
        ) : view === "CLOSET" ? (
          <>
            <div className="flex flex-col sm:flex-row gap-2 mb-3">
              <Input
                size="sm"
                aria-label="Search"
                placeholder="Search name, brand, color, fabric…"
                value={search}
                onValueChange={setSearch}
                isClearable
                onClear={() => setSearch("")}
              />
            </div>
            <div className="flex flex-wrap gap-1.5 mb-2">
              <Chip on={!category} onClick={() => setCategory("")} label="All" count={complete ? mine.length : undefined} />
              {tree.map((t) => (
                <Chip key={t.name} on={openTop?.name === t.name} onClick={() => setCategory(t.name)} label={t.name} count={complete || !catNext[t.name] ? countIn(t.name) : undefined} />
              ))}
            </div>
            {openTop && openTop.subs.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2 pl-3 border-l-2 border-default-200">
                <Chip on={category.toLowerCase() === openTop.name.toLowerCase()} onClick={() => setCategory(openTop.name)} label={`All ${openTop.name.toLowerCase()}`} count={complete ? countIn(openTop.name) : undefined} />
                {openTop.subs.map((c) => (
                  <Chip key={c} on={category.toLowerCase() === c.toLowerCase()} onClick={() => setCategory(c)} label={categoryLeaf(c)} count={complete ? countIn(c) : undefined} />
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5 mb-2">
              <Chip on={status === "OWNED"} onClick={() => setStatus("OWNED")} label="Wearing" />
              <Chip on={status === ""} onClick={() => setStatus("")} label="Everything" />
              {WARDROBE_STATUSES.map((s) => (
                <Chip key={s} on={status === s} onClick={() => setStatus(s)} label={WARDROBE_STATUS_LABELS[s]} count={complete ? mine.filter((i) => (i.status ?? "KEEP") === s).length : undefined} />
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5 mb-6">
              <Chip on={inLook === "YES"} onClick={() => setInLook(inLook === "YES" ? "" : "YES")} label="In a look" count={complete ? mine.filter((i) => inLooks.has(i.id)).length : undefined} />
              <Chip on={inLook === "NO"} onClick={() => setInLook(inLook === "NO" ? "" : "NO")} label="Not in a look" count={complete ? mine.filter((i) => !inLooks.has(i.id)).length : undefined} />
            </div>
            {complete ? (
              <div className="flex flex-wrap items-center gap-2 mb-4">
                <p className="text-xs text-default-400 flex-1">
                  {counts.owned} owned · {counts.wish} on the wishlist · {counts.photos} of {mine.length} have photos
                </p>
                {!selecting && (
                  <Button size="sm" variant="flat" onPress={() => setSelecting(true)} isDisabled={!shown.length}>
                    Select
                  </Button>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 mb-4">
                <p className="text-xs text-default-400">
                  {closetLoading || allBusy ? "Loading…" : `Showing up to ${CATEGORY_PAGE} pieces per category.`}
                </p>
                {!closetLoading && (
                  <Button size="sm" variant="flat" onPress={() => loadEverything()} isLoading={allBusy}>
                    Load all
                  </Button>
                )}
              </div>
            )}

            {selecting && (
              <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 mb-4 p-2 rounded-lg border border-primary-200 bg-primary-50 dark:bg-primary-50/20">
                <span className="text-sm font-medium px-1">{selected.size} selected</span>
                <Button size="sm" variant="light" onPress={() => setSelected(new Set(shown.map((i) => i.id)))}>
                  All shown ({shown.length})
                </Button>
                <Button size="sm" variant="light" onPress={() => setSelected(new Set())} isDisabled={!selected.size}>
                  None
                </Button>
                <span className="flex-1" />
                <Button size="sm" color="primary" onPress={() => setBulkOpen(true)} isDisabled={!selected.size || moving}>
                  Edit…
                </Button>
                <Button size="sm" color="danger" variant="flat" onPress={deleteSelected} isLoading={moving && !bulkOpen} isDisabled={!selected.size}>
                  Delete
                </Button>
                <Button size="sm" variant="light" onPress={stopSelecting}>
                  Cancel
                </Button>
              </div>
            )}

            {!groups.length ? (
              closetLoading || allBusy ? (
                <div className="flex justify-center py-20">
                  <Spinner />
                </div>
              ) : (
                <div className="border border-dashed border-default-300 rounded-lg p-10 text-center text-default-500">
                  {mine.length ? "Nothing matches these filters." : "Nothing here yet. Use Add item to start this closet."}
                </div>
              )
            ) : (
              groups.map(([c, list]) => (
                <section key={c} className="mb-8">
                  <h2 className="text-lg font-semibold mb-3">
                    {c} <span className="text-xs text-default-400 font-normal">{list.length}{!complete && catNext[c] ? "+" : ""}</span>
                  </h2>
                  {subCategoryParts(c, list, tree).map(([sub, part]) => (
                    <div key={sub ?? ""} className={sub ? "mt-4" : ""}>
                      {sub && (
                        <h3 className="text-sm font-medium text-default-600 mb-2">
                          {categoryLeaf(sub)} <span className="text-xs text-default-400 font-normal">{part.length}</span>
                        </h3>
                      )}
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {part
                          .slice()
                          .sort(compareClosetItems)
                          .map((it) => (
                            <ItemCard
                              key={it.id}
                              item={it}
                              selected={selecting ? selected.has(it.id) : undefined}
                              onOpen={() => (selecting ? toggleSelected(it.id) : openItem(it))}
                            />
                          ))}
                      </div>
                    </div>
                  ))}
                  {!complete && catNext[c] && (
                    <div className="mt-3">
                      <Button size="sm" variant="flat" onPress={() => loadMore(c)} isLoading={catBusy === c}>
                        Load more {c.toLowerCase()}
                      </Button>
                    </div>
                  )}
                </section>
              ))
            )}
          </>
        ) : view === "LOOKS" ? (
          myLooks.length ? (
            <>
            <div className="flex flex-col sm:flex-row gap-2 mb-3">
              <Input
                size="sm"
                aria-label="Search looks"
                placeholder="Search title, occasion, palette, pieces…"
                value={lookSearch}
                onValueChange={setLookSearch}
                isClearable
                onClear={() => setLookSearch("")}
              />
            </div>
            <div className="flex flex-wrap gap-1.5 mb-6">
              <Chip on={!lookOccasion} onClick={() => setLookOccasion("")} label="Any occasion" count={myLooks.length} />
              {occasions.map(([k, o]) => (
                <Chip key={k} on={lookOccasion === k} onClick={() => setLookOccasion(lookOccasion === k ? "" : k)} label={o.label} count={o.count} />
              ))}
              <Chip on={lookTryOn} onClick={() => setLookTryOn((v) => !v)} label="Has try-on" count={myLooks.filter((l) => l.previewImageKey).length} />
            </div>
            {!shownLooks.length && (
              <div className="border border-dashed border-default-300 rounded-lg p-10 text-center text-default-500">Nothing matches these filters.</div>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {shownLooks.map((l) => (
                <LookCard
                  key={l.id}
                  title={l.title}
                  previewImageKey={l.previewImageKey}
                  previewCollapsible
                  occasion={l.occasion}
                  palette={l.palette}
                  note={l.note}
                  itemIds={l.itemIds}
                  byId={byId}
                  onOpenItem={openItem}
                  actions={
                    <>
                      <Button size="sm" variant="flat" onPress={() => woreToday(((l.itemIds ?? []) as string[]).filter(Boolean), l.id)}>
                        Wore it today
                      </Button>
                      <Button size="sm" variant="light" onPress={() => openLook(l)}>
                        Edit
                      </Button>
                    </>
                  }
                />
              ))}
            </div>
            </>
          ) : (
            <div className="border border-dashed border-default-300 rounded-lg p-10 text-center text-default-500">
              No looks yet. Build one with New look, or save one from the suggester.
            </div>
          )
        ) : view === "TRIPS" ? (
          <TripPanel
            key={personId}
            personId={personId}
            personName={person.name}
            categories={categories}
            tripId={tripId}
            onTripChange={setTripId}
            byId={byId}
            onOpenItem={openItem}
            lookPreview={(lookId) => looks.find((x) => x.id === lookId)?.previewImageKey ?? null}
            onOpenLook={(l, packItemIds, done) => {
              const opts = { after: done, scope: { label: "Packed for the trip", itemIds: packItemIds } };
              const saved = l.lookId ? looks.find((x) => x.id === l.lookId) : undefined;
              if (l.lookId && !saved) {
                addToast({ title: "That saved look was deleted", description: "Unpin it to let the planner change it.", color: "warning" });
                return;
              }
              if (saved) openLook(saved, null, opts);
              else openLook(null, { title: l.title, occasion: l.occasion, note: l.why, itemIds: l.itemIds, source: "SUGGESTED" }, opts);
            }}
          />
        ) : (
          <SuggestPanel
            key={personId}
            hasReference={wardrobeTryOnAvailable && !!profile?.referenceImageKeys?.some(Boolean)}
            onSettings={() => setProfileOpen(true)}
            personId={personId}
            personName={person.name}
            byId={byId}
            onOpenItem={openItem}
            onSave={(s) => openLook(null, { ...s, note: s.why, itemIds: ((s.itemIds ?? []) as string[]).filter(Boolean), source: "SUGGESTED" })}
            onWear={(s) => woreToday(((s.itemIds ?? []) as string[]).filter(Boolean))}
          />
        )}
      </div>

      {person && (
        <>
          <BulkEditModal isOpen={bulkOpen} count={selected.size} tree={tree} saving={moving} onClose={() => setBulkOpen(false)} onApply={applyBulk} />
          <ItemModal
            isOpen={itemOpen}
            onClose={() => {
              setItemOpen(false);
              setUrlQuery({ item: null });
            }}
            editing={editingItem}
            ownerPersonId={person.id}
            categories={categories}
            defaultCategory={category || undefined}
            defaultStatus={status && status !== "OWNED" ? status : undefined}
            onSaved={loadAll}
          />
          <LookModal
            isOpen={lookOpen}
            onClose={() => setLookOpen(false)}
            editing={editingLook}
            draft={lookDraft}
            ownerPersonId={person.id}
            items={mine}
            categories={categories}
            nextSortOrder={(myLooks[myLooks.length - 1]?.sortOrder ?? myLooks.length) + 1}
            scope={lookScope}
            onSaved={(saved) => {
              afterLookSave.current?.(saved);
              afterLookSave.current = null;
              loadAll();
            }}
          />
          <ProfileModal
            isOpen={profileOpen}
            onClose={() => setProfileOpen(false)}
            personId={person.id}
            personName={person.name}
            profile={profile}
            categories={categories}
            onSaved={loadAll}
          />
        </>
      )}
    </DefaultLayout>
  );
}

// ── Pieces ─────────────────────────────────────────────────────────────────

function Chip({ on, onClick, label, count }: { on: boolean; onClick: () => void; label: string; count?: number }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-3 py-0.5 rounded-full text-sm ${on ? "bg-primary text-primary-foreground" : "bg-default-100 text-default-600"}`}
    >
      {label}
      {count != null && <span className="opacity-70 ml-1 text-xs">{count}</span>}
    </button>
  );
}

function ItemCard({ item, onOpen, selected }: { item: WardrobeItem; onOpen: () => void; selected?: boolean }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-pressed={selected}
      className={`relative h-full text-left rounded-lg border bg-content1 overflow-hidden hover:border-primary transition-colors flex flex-col ${selected ? "border-primary ring-2 ring-primary" : "border-default-200"}`}
    >
      {selected !== undefined && (
        <span
          aria-hidden
          className={`absolute top-2 left-2 z-10 w-5 h-5 rounded-full border-2 flex items-center justify-center text-[11px] ${selected ? "bg-primary border-primary text-primary-foreground" : "bg-content1/90 border-default-400"}`}
        >
          {selected ? "✓" : ""}
        </span>
      )}
      {/* The whole photo, scaled to fit and centered (product shots vary in shape). */}
      <PhotoCarousel item={item} className="aspect-[4/3] p-2" width={480} fit="contain" />
      {/* Every line reserves its space (brand, two name lines, footer) so all
          cards come out the same height whatever they contain. */}
      <div className="p-3 flex flex-col gap-1 min-w-0">
        <span className="h-4 text-[10px] uppercase tracking-wider text-default-400 truncate">{item.brand ?? ""}</span>
        <span className="min-h-[2.75em] text-sm font-medium leading-snug line-clamp-2">{item.name}</span>
        <span className="flex items-center gap-1.5 text-xs text-default-500 min-w-0">
          <Swatch hex={item.colorHex} />
          <span className="truncate">{[item.color, item.size].filter(Boolean).join(" · ") || "No color set"}</span>
        </span>
        <span className="h-5 flex items-center gap-1.5 mt-1">
          {/* KEEP is the default — only call out the exceptions. */}
          {item.status && item.status !== "KEEP" && <StatusChip status={item.status} />}
          {(item.quantity ?? 1) > 1 && <span className="text-[10px] font-medium text-default-600 bg-default-100 rounded px-1.5 py-0.5">×{item.quantity}</span>}
          {item.lastWornOn && <span className="text-[10px] text-default-400">worn {item.lastWornOn}</span>}
        </span>
      </div>
    </button>
  );
}

function SuggestPanel({
  hasReference,
  onSettings,
  personId,
  personName,
  byId,
  onOpenItem,
  onSave,
  onWear,
}: {
  hasReference: boolean;
  onSettings: () => void;
  personId: string;
  personName: string;
  byId: Map<string, WardrobeItem>;
  onOpenItem: (it: WardrobeItem) => void;
  onSave: (s: Suggestion) => void;
  onWear: (s: Suggestion) => void;
}) {
  const [date, setDate] = useState(todayYmd());
  const [occasion, setOccasion] = useState("");
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Suggestion[]>([]);
  const [context, setContext] = useState("");
  const [instructions, setInstructions] = useState("");
  const [renderInstructions, setRenderInstructions] = useState("");
  const [brief, setBrief] = useState("");
  const [autoPreview, setAutoPreview] = useState(false);
  const [previewBatch, setPreviewBatch] = useState(false);
  const [batch, setBatch] = useState(0);
  const [history, setHistory] = useState<TryOnJob[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [historyVersion, setHistoryVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!wardrobeTryOnAvailable) return;
      try {
        const jobs = await listAllPages<TryOnJob>({ list: async (options: unknown) => {
          const list = client.models.homeWardrobeTryOn.list as unknown as (input: unknown) => Promise<{ data: TryOnJob[]; errors?: { message: string }[]; nextToken?: string | null }>;
          const response = await list(options);
          if (response.errors?.length) throw new Error(response.errors[0].message);
          return response;
        } }, { filter: { ownerPersonId: { eq: personId } } });
        if (!cancelled) {
          setHistory(jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12));
          setHistoryError("");
          if (jobs.some(job => (job.status === "QUEUED" || job.status === "PROCESSING") && Date.now() - new Date(job.updatedAt).getTime() < 10 * 60_000)) timer = setTimeout(refresh, 10_000);
        }
      } catch { if (!cancelled) setHistoryError("Couldn't load recent previews."); }
    }
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [personId, historyVersion]);

  useEffect(() => {
    setResults([]);
    setContext("");
  }, [personId]);

  async function run() {
    setBusy(true);
    try {
      const { data, errors } = await client.mutations.suggestOutfit({
        personId,
        date,
        occasion: occasion.trim() || null,
        request: [request.trim(), instructions.trim() && `Wearing instructions: ${instructions.trim()}`].filter(Boolean).join("\n") || null,
        count: 3,
      });
      if (errors?.length) throw new Error(errors[0].message);
      if (data?.error && !data.suggestions?.length) throw new Error(data.error);
      setResults((data?.suggestions ?? []).filter((s): s is NonNullable<typeof s> => !!s));
      setRenderInstructions(instructions.trim());
      setBrief([occasion.trim(), request.trim()].filter(Boolean).join("\n"));
      setPreviewBatch(autoPreview && hasReference);
      setBatch(b => b + 1);
      setContext(data?.context ?? "");
    } catch (err: any) {
      addToast({ title: "No suggestions", description: err?.message ?? String(err), color: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-xl border border-default-200 bg-content1 p-4 flex flex-col gap-3">
        <p className="text-sm text-default-600">
          Picks outfits from {personName}&apos;s closet using the style brief in Closet settings, the day&apos;s weather and calendar, and what was worn
          in the last few days.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <DateInput label="Day" value={date} onChange={setDate} />
          <Input label="Occasion" placeholder="Office, golf, dinner out…" value={occasion} onValueChange={setOccasion} />
        </div>
        <Textarea label="Describe the look" placeholder="Dinner downtown, relaxed but polished. My wife is wearing an emerald dress. Use my chestnut boots…" value={request} onValueChange={setRequest} minRows={3} />
        <Textarea label="How to wear the pieces" description="These instructions also shape the try-on image." placeholder="Shirt tucked in, jacket open, trousers over boots…" value={instructions} onValueChange={setInstructions} maxLength={2000} minRows={2} />
        {!wardrobeTryOnAvailable ? null : hasReference ? <label className="text-sm flex items-center gap-2"><input type="checkbox" checked={autoPreview} onChange={e => setAutoPreview(e.target.checked)} />Automatically preview all three outfits</label> : <div className="text-sm text-default-500">Add a reference photo to preview outfits on you. <Button size="sm" variant="light" onPress={onSettings}>Open Closet settings</Button></div>}
        <div>
          <Button color="primary" startContent={!busy && <FaMagic size={12} />} onPress={run} isLoading={busy}>
            Suggest outfits
          </Button>
        </div>
      </div>
      {context && <p className="text-xs text-default-500">Based on: {context}</p>}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {results.map((s, n) => (
          <LookCard
            key={`${batch}-${n}`}
            title={s.title}
            occasion={s.occasion}
            palette={s.palette}
            note={s.why}
            preview={hasReference && <TryOnPreview
              personId={personId}
              itemIds={(s.itemIds ?? []).filter((id): id is string => !!id)}
              instructions={renderInstructions}
              autoStart={previewBatch}
              onStarted={() => setHistoryVersion(v => v + 1)}
              onReady={job => setResults(current => current.map((result, index) => index === n ? { ...result, previewImageKey: job.previewImageKey, tryOnJobId: job.id } : result))}
            />}
            itemIds={s.itemIds}
            wishlistItemIds={s.wishlistItemIds}
            byId={byId}
            onOpenItem={onOpenItem}
            actions={
              <>
                <Button size="sm" variant="flat" color="primary" onPress={() => onSave({ ...s, stylingInstructions: renderInstructions, generationBrief: brief })}>
                  Save as look
                </Button>
                <Button size="sm" variant="flat" onPress={() => onWear(s)}>
                  Wear it today
                </Button>
              </>
            }
          />
        ))}
      </div>
      {!wardrobeTryOnAvailable && <p role="status" className="text-sm text-default-500">{wardrobeTryOnSetupMessage}</p>}
      {historyError && <p role="alert" className="text-sm text-danger">{historyError}</p>}
      {history.length > 0 && <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Recent try-ons</h2>
        <p className="text-sm text-default-500">Previews are kept here even if you leave the page. Reusing the same clothes, reference photos and wearing instructions reuses the image.</p>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {history.map(job => <LookCard key={job.id} title="Outfit preview" itemIds={job.itemIds} byId={byId} onOpenItem={onOpenItem}
            previewImageKey={job.status === "READY" ? job.previewImageKey : null}
            note={job.stylingInstructions}
            preview={job.status !== "READY" && <TryOnPreview personId={personId} itemIds={(job.itemIds ?? []).filter((id): id is string => !!id)} instructions={job.stylingInstructions ?? ""} initialJobId={job.id} onStarted={() => setHistoryVersion(v => v + 1)} onReady={() => setHistoryVersion(v => v + 1)} />}
            actions={job.status === "READY" && <Button size="sm" color="primary" variant="flat" onPress={() => onSave({ title: "My look", itemIds: job.itemIds, previewImageKey: job.previewImageKey, tryOnJobId: job.id, stylingInstructions: job.stylingInstructions })}>Save as look</Button>}
          />)}
        </div>
      </section>}
    </div>
  );
}
