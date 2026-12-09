// Trip looks tab on /wardrobe: pick a trip, say how much luggage and what
// you'll be doing, and get a packing list plus a look for each day and
// activity, built from the destination's weather (forecast or past years'
// averages). One saved plan per (trip, person) in homeWardrobeTripPlan; see
// lib/wardrobe-trip.ts for the planner itself.
//
// Start from the stylist's picks or your own (TripPicker): with your own,
// the looks use only what you picked and a review says whether it works
// (weather, counts for the days, luggage), with pieces to add or leave home.
// "A look for each day" off gives mix-and-match looks instead.

import React, { useEffect, useMemo, useRef, useState } from "react";
import NextLink from "next/link";
import { generateClient } from "aws-amplify/data";
import { addToast } from "@heroui/react";
import { Button } from "@heroui/button";
import { Input, Textarea } from "@heroui/input";
import { Select, SelectItem } from "@heroui/select";
import { FaCheck, FaExchangeAlt, FaListUl, FaMagic, FaMinus, FaPlus, FaThumbtack, FaTimes, FaTrash, FaUndo } from "react-icons/fa";
import { Switch } from "@heroui/switch";

import { listAllPages } from "@/lib/list-all";
import { photoUrl } from "@/lib/image-loader";
import { isWearable, mainImage, quantityOf } from "@/lib/wardrobe";
import { formatTripRange } from "@/lib/trip";
import {
  TRIP_CAPACITIES,
  TRIP_CAPACITY_LABELS,
  TRIP_REVIEW_LABELS,
  addTripPlanItem,
  categoryCounts,
  categoryCountsLabel,
  packCount,
  parseJsonField,
  picksOf,
  planPicks,
  removeTripPlanItem,
  swapTripPlanItem,
  tripDates,
  type TripActivity,
  type TripCapacity,
  type TripDayWeather,
  type TripLook,
  type TripPicks,
  type TripPlan,
  type TripPlanMode,
  type TripReview,
} from "@/lib/wardrobe-trip";
import {
  TRIP_PLAN_POLL_LIMIT_MS as POLL_LIMIT_MS,
  TRIP_PLAN_POLL_MS as POLL_MS,
  editTripPlanPatch,
  forgetFeedbackPatch,
  groupByCategory,
  latestTripPlan,
  moveTripLookPatch,
  packEditSummary,
  pinTripLookPatch,
  setPackCopiesPatch,
  shownTripPlan,
  sortTripsForPlanning,
  togglePackedPatch,
  tripDayLabel as dayLabel,
  tripPlanOf,
  tripPlanStillGenerating,
  tripsForPerson,
  undoTripPlanPatch,
  type TripPlanPatch,
} from "@/lib/wardrobe-trip-edits";
import type { Schema } from "@/amplify/data/resource";
import type { WardrobeItem } from "./shared";
import { LookCard } from "./look-card";
import { PackChecklistModal } from "./pack-checklist-modal";
import { PackPieceModal, type PackPickerMode } from "./pack-piece-modal";
import { TripPicker } from "./trip-picker";
import { SearchSelect } from "@/components/search-select";

const client = generateClient<Schema>({ authMode: "userPool" });

type Trip = Schema["homeTrip"]["type"];
type Plan = Schema["homeWardrobeTripPlan"]["type"];
type SavedLook = Pick<Schema["homeWardrobeLook"]["type"], "id" | "title" | "occasion" | "note" | "itemIds">;

function todayYmd(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function TripPanel({
  personId,
  personName,
  tripId,
  onTripChange,
  byId,
  onOpenItem,
  lookPreview,
  onOpenLook,
  categories = [],
}: {
  /** The closet's categories in their configured order: the pack list's groups follow it. */
  categories?: string[];
  personId: string;
  personName: string;
  tripId: string;
  onTripChange: (id: string) => void;
  byId: Map<string, WardrobeItem>;
  onOpenItem: (it: WardrobeItem) => void;
  // The saved look's try-on image, if it has one (shown collapsed on a pinned trip look).
  lookPreview?: (lookId: string) => string | null;
  // Opens the look dialog: the saved look when `look.lookId` is set, else a
  // draft to save. `done` gets the saved look (undefined when deleted) so the
  // plan can pin it; `packItemIds` scopes the pieces picker to the trip.
  onOpenLook: (look: TripLook, packItemIds: string[], done: (saved?: SavedLook) => void) => void;
}) {
  const [trips, setTrips] = useState<Trip[]>([]);
  const [tripsLoaded, setTripsLoaded] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planLoaded, setPlanLoaded] = useState(false);
  // The setup form (luggage, picks, activities…): open to plan, folded away once there's a plan.
  const [setupOpen, setSetupOpen] = useState(false);
  const [capacity, setCapacity] = useState<TripCapacity>("CARRY_ON");
  const [maxPieces, setMaxPieces] = useState("12");
  const [activities, setActivities] = useState<TripActivity[]>([]);
  const [request, setRequest] = useState("");
  const [mode, setMode] = useState<TripPlanMode>("SUGGEST");
  const [picks, setPicks] = useState<TripPicks>({ itemIds: [], copies: {} });
  const [perDay, setPerDay] = useState(true);
  const [busy, setBusy] = useState(false); // the mutation call is in flight
  const [polling, setPolling] = useState(false); // waiting on a saved GENERATING plan
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [change, setChange] = useState("");
  const [tweaking, setTweaking] = useState(false); // the running job is a tweak, not a fresh plan
  const [picker, setPicker] = useState<PackPickerMode | null>(null); // replacing a packed piece, or adding one
  const [editBusy, setEditBusy] = useState(false); // a direct packing-list edit is saving
  const pollUntil = useRef(0);

  useEffect(() => {
    (async () => {
      try {
        const all = await listAllPages<Trip>(client.models.homeTrip);
        // Trips this person is on; trips with no participants count for everyone.
        setTrips(sortTripsForPlanning(tripsForPerson(all, personId), todayYmd()));
      } catch (err) {
        console.error("Failed to load trips:", err);
        addToast({ title: "Couldn't load trips", color: "danger" });
      } finally {
        setTripsLoaded(true);
      }
    })();
  }, [personId]);

  // Default to the next trip when the URL doesn't name one.
  useEffect(() => {
    if (tripsLoaded && !tripId && trips[0]) onTripChange(trips[0].id);
  }, [tripsLoaded, tripId, trips]); // eslint-disable-line react-hooks/exhaustive-deps

  const trip = trips.find((t) => t.id === tripId) ?? null;
  const dates = useMemo(() => (trip ? tripDates(trip.startDate, trip.endDate) : []), [trip]);

  async function loadPlan(): Promise<Plan | null> {
    if (!tripId) return null;
    const rows = await listAllPages<Plan>(client.models.homeWardrobeTripPlan, {
      filter: { tripId: { eq: tripId }, personId: { eq: personId } },
    });
    const p = latestTripPlan(rows);
    setPlan(p);
    return p;
  }

  // Load the saved plan and its inputs when the trip changes.
  useEffect(() => {
    setPlan(null);
    setPlanLoaded(false);
    if (!tripId) return;
    let cancelled = false;
    (async () => {
      const p = await loadPlan().catch(() => null);
      if (cancelled) return;
      setPlanLoaded(true);
      setSetupOpen(!p || p.status === "FAILED");
      setCapacity((p?.capacity as TripCapacity | null) ?? "CARRY_ON");
      setMaxPieces(String(p?.maxPieces ?? 12));
      setActivities(parseJsonField<TripActivity[]>(p?.activities, []));
      setRequest(p?.request ?? "");
      setMode((p?.mode as TripPlanMode | null) ?? "SUGGEST");
      setPicks(p ? picksOf(p) : { itemIds: [], copies: {} });
      setPerDay(p?.perDay !== false);
      // A plan still generating (e.g. started before a reload) gets polled.
      if (tripPlanStillGenerating(p)) {
        pollUntil.current = Date.now() + POLL_LIMIT_MS;
        setPolling(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tripId, personId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll the plan until the Lambda marks it READY or FAILED.
  useEffect(() => {
    if (!polling) return;
    const t = setInterval(async () => {
      const p = await loadPlan().catch(() => null);
      if (p && p.status !== "GENERATING") {
        finish(p);
      } else if (Date.now() > pollUntil.current) {
        pollUntil.current = 0;
        setPolling(false);
        addToast({ title: "Still working on it", description: "Check back in a minute.", color: "warning" });
      }
    }, POLL_MS);
    return () => clearInterval(t);
  }, [polling]); // eslint-disable-line react-hooks/exhaustive-deps

  function finish(p: Plan | null) {
    pollUntil.current = 0;
    setPolling(false);
    if (p?.status === "FAILED") addToast({ title: "No trip plan", description: p.error ?? undefined, color: "danger" });
    // A tweak that didn't work leaves the old plan READY, with the error.
    else if (tweaking && p?.error) addToast({ title: "Couldn't make that change", description: p.error, color: "danger" });
    else if (tweaking) setChange("");
    if (p?.status === "READY") setSetupOpen(false);
  }

  // A fresh plan from the form, or (with `revision`) a tweak of the saved one.
  async function generate(revision?: string) {
    if (!trip) return;
    if (!revision && mode === "PICKED" && picks.itemIds.length < 2) {
      addToast({ title: "Pick at least two pieces", description: "Tick what you'd pack below, then check.", color: "warning" });
      return;
    }
    setBusy(true);
    setTweaking(!!revision);
    try {
      const { data, errors } = await client.mutations.planTripOutfits({
        tripId: trip.id,
        personId,
        capacity,
        maxPieces: capacity === "PIECES" ? Number(maxPieces) || 12 : null,
        activities: JSON.stringify(activities.filter((a) => a.text.trim())),
        request: request.trim() || null,
        revision: revision ?? null,
        mode,
        perDay,
        pickedItemIds: mode === "PICKED" ? picks.itemIds : null,
        pickedCopies: mode === "PICKED" ? JSON.stringify(picks.copies ?? {}) : null,
      });
      if (errors?.length) throw new Error(errors[0].message);
      const p = await loadPlan();
      if (p?.status === "FAILED" || data?.error) {
        addToast({ title: revision ? "Couldn't make that change" : "No trip plan", description: data?.error ?? p?.error ?? undefined, color: "danger" });
      } else {
        if (revision) setChange("");
        if (p?.status === "READY") setSetupOpen(false);
      }
    } catch (err) {
      // Usually AppSync's 30s timeout: the Lambda is still running and will
      // save the plan, so poll for it.
      console.warn("planTripOutfits returned early:", err);
      pollUntil.current = Date.now() + POLL_LIMIT_MS;
      setPolling(true);
    } finally {
      setBusy(false);
    }
  }

  async function togglePacked(id: string) {
    if (plan) await savePlan(togglePackedPatch(plan, id));
  }

  // Patches come from lib/wardrobe-trip-edits.ts, shared with the mobile screen.
  async function savePlan(patch: TripPlanPatch): Promise<boolean> {
    if (!plan) return false;
    setPlan({ ...plan, ...(patch as Partial<Plan>) });
    const r = await client.models.homeWardrobeTripPlan.update({ id: plan.id, ...(patch as any) }); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (r.errors?.length) addToast({ title: "Couldn't save", description: r.errors[0].message, color: "danger" });
    return !r.errors?.length;
  }

  // Pin look `n` to a saved closet look (taking any edits made while saving), or unpin it.
  async function pinLook(n: number, saved: SavedLook | null) {
    const patch = plan && pinTripLookPatch(plan, n, saved);
    if (patch) await savePlan(patch);
  }

  // Swap the plan with the one before the last tweak or re-plan, so undo can be undone.
  async function undo() {
    const patch = plan && undoTripPlanPatch(plan);
    if (patch) await savePlan(patch);
  }

  // Direct packing-list edits (replace / remove / add) without the model. Each
  // goes through previousPlan like a tweak does, so "Undo last change" works.
  async function editPack(edit: (current: TripPlan) => { plan: TripPlan; changedLooks?: number; pinnedKept?: number }, title: string, keptName?: string) {
    if (!plan) return;
    const current = tripPlanOf(plan);
    const { plan: next, changedLooks = 0, pinnedKept = 0 } = edit(current);
    if (next === current) return;
    setEditBusy(true);
    try {
      const patch = editTripPlanPatch(plan, next);
      const ok = await savePlan(patch);
      if (!ok) return;
      if (patch.pickedItemIds) setPicks({ itemIds: patch.pickedItemIds, copies: parseJsonField<Record<string, number>>(patch.pickedCopies, {}) });
      setPicker(null);
      addToast({ title, description: packEditSummary(changedLooks, pinnedKept, keptName), color: "success" });
    } finally {
      setEditBusy(false);
    }
  }

  const replaceItem = (from: WardrobeItem, to: WardrobeItem) => editPack((c) => swapTripPlanItem(c, from, to), `${to.name} replaces ${from.name}`, from.name);
  // The pack list's − / +: copies of a piece owned more than once.
  async function setPackCopies(it: WardrobeItem, n: number) {
    const patch = plan && setPackCopiesPatch(plan, it, n);
    if (!patch || !(await savePlan(patch))) return;
    if (plan.mode === "PICKED") setPicks({ itemIds: picksOf(plan).itemIds, copies: parseJsonField<Record<string, number>>(patch.pickedCopies, {}) });
  }
  const removeItem = (it: WardrobeItem) => editPack((c) => removeTripPlanItem(c, it.id), `${it.name} removed`, it.name);
  const addItem = (it: WardrobeItem) => editPack((c) => ({ plan: addTripPlanItem(c, it.id) }), `${it.name} added to the packing list`);
  async function moveLook(n: number, date: string | null) {
    const m = plan && moveTripLookPatch(plan, n, date);
    if (!m) return;
    const ok = await savePlan(m.patch);
    if (!ok) return;
    const where = date ? dayLabel(date) : "any day";
    addToast({
      title: `${m.moved.title} moved to ${where}`,
      description: m.swappedWith ? `${m.swappedWith.title} takes ${m.moved.date ? dayLabel(m.moved.date) : "no day"}` : undefined,
      color: "success",
    });
  }

  // Remove the saved plan altogether: looks, packing list, packed ticks and the
  // feedback that every later plan would still follow. The form keeps its
  // values, so the next "Plan trip looks" starts clean from them.
  async function deletePlan() {
    if (!plan || !trip) return;
    if (!confirm(`Delete the plan for ${trip.name}? The looks, packing list and earlier changes go; the form keeps what's typed in it.`)) return;
    const r = await client.models.homeWardrobeTripPlan.delete({ id: plan.id });
    if (r.errors?.length) {
      addToast({ title: "Couldn't delete the plan", description: r.errors[0].message, color: "danger" });
      return;
    }
    setPlan(null);
    setChange("");
    setSetupOpen(true);
  }

  const setActivity = (n: number, patch: Partial<TripActivity>) =>
    setActivities((list) => list.map((a, i) => (i === n ? { ...a, ...patch } : a)));

  const working = busy || polling;
  // While a tweak or re-plan runs, keep showing the plan it started from.
  const ready = shownTripPlan(plan);
  const feedback = (plan?.feedback ?? []).filter((x): x is string => !!x);
  const canUndo = !!plan?.previousPlan && !working;
  const weather = parseJsonField<TripDayWeather[]>(ready?.weather, []);
  const looks = parseJsonField<TripLook[]>(ready?.looks, []);
  const pack = (ready?.packItemIds ?? []).map((id) => (id ? byId.get(id) : undefined)).filter((x): x is WardrobeItem => !!x);
  const packed = new Set((ready?.packedItemIds ?? []).filter(Boolean) as string[]);
  const packIds = pack.map((it) => it.id);
  // What a packed piece can be replaced with: this person's wearable closet.
  const closet = useMemo(
    () => Array.from(byId.values()).filter((i) => i.ownerPersonId === personId && isWearable(i)),
    [byId, personId],
  );
  const packGroups = useMemo(() => groupByCategory(pack, categories), [pack, categories]);
  // Copies come from the picks on a PICKED plan, else from the looks.
  const packPicks = ready ? planPicks(ready) : null;
  const copiesOf = (p: WardrobeItem) => packCount(p, looks, packPicks);
  const review = ready?.mode === "PICKED" ? parseJsonField<TripReview | null>(ready.review, null) : null;

  if (tripsLoaded && !trips.length) {
    return (
      <div className="border border-dashed border-default-300 rounded-lg p-10 text-center text-default-500">
        No trips for {personName} yet. <NextLink href="/trips/new" className="text-primary">Add a trip</NextLink> first, with its dates and destination.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="rounded-xl border border-default-200 bg-content1 p-4 flex flex-col gap-3">
        {setupOpen && <p className="text-sm text-default-600">
          Plans what {personName} should pack and wear each day, from the destination&apos;s weather (the forecast when the trip is within 16 days,
          otherwise the last few years for those dates), the trip&apos;s reservations and the activities below.
        </p>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-end">
          <SearchSelect
            label="Trip"
            value={tripId ?? ""}
            onChange={(v) => v && onTripChange(v)}
            isLoading={!tripsLoaded}
            options={trips.map((t) => ({ key: t.id, label: t.name, detail: formatTripRange(t.startDate, t.endDate) }))}
          />
          {trip && (
            <p className="text-xs text-default-500 pb-2">
              {trip.destination?.city ?? "No destination set"} · {dates.length} day{dates.length === 1 ? "" : "s"} ·{" "}
              <NextLink href={`/trips/${trip.id}`} className="text-primary">
                Open trip
              </NextLink>
              {trip.destination?.latitude == null && " · add a destination to the trip for weather"}
            </p>
          )}
        </div>

        {!setupOpen && planLoaded && plan && (
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-sm text-default-600 flex-1 min-w-0">
              {[
                capacity === "PIECES" ? `${maxPieces} pieces` : TRIP_CAPACITY_LABELS[capacity],
                mode === "PICKED" ? `your picks (${picks.itemIds.length})` : "stylist picks",
                perDay ? "a look for each day" : "mix-and-match looks",
                activities.filter((a) => a.text.trim()).length ? `${activities.filter((a) => a.text.trim()).length} activities` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <Button size="sm" variant="flat" startContent={<FaMagic size={11} />} onPress={() => setSetupOpen(true)} isDisabled={working}>
              Change picks or settings
            </Button>
          </div>
        )}

        {setupOpen && (<>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm text-default-600">Luggage</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {TRIP_CAPACITIES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCapacity(c)}
                className={`px-3 py-1 rounded-full text-sm ${capacity === c ? "bg-primary text-primary-foreground" : "bg-default-100 text-default-600"}`}
              >
                {TRIP_CAPACITY_LABELS[c]}
              </button>
            ))}
            {capacity === "PIECES" && (
              <Input
                size="sm"
                type="number"
                aria-label="Number of pieces"
                className="w-28"
                min={1}
                max={60}
                value={maxPieces}
                onValueChange={setMaxPieces}
                endContent={<span className="text-xs text-default-400">pieces</span>}
              />
            )}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm text-default-600">What to pack</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ["SUGGEST", "Stylist picks"],
              ["PICKED", "I'll pick"],
            ] as const).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  // Picking yourself after a stylist plan: start from what it packed.
                  if (m === "PICKED" && !picks.itemIds.length && packIds.length) setPicks({ itemIds: packIds, copies: {} });
                }}
                className={`px-3 py-1 rounded-full text-sm ${mode === m ? "bg-primary text-primary-foreground" : "bg-default-100 text-default-600"}`}
              >
                {label}
              </button>
            ))}
            <Switch size="sm" className="ml-3" isSelected={perDay} onValueChange={setPerDay}>
              <span className="text-sm">A look for each day</span>
            </Switch>
            {!perDay && <span className="text-xs text-default-500">Mix-and-match looks instead, plus one per activity</span>}
          </div>
          {mode === "PICKED" && (
            <div className="mt-1 rounded-lg border border-default-200 p-3">
              <p className="text-xs text-default-500 mb-2">
                Tick what you&apos;d pack. The looks use only these, and you get an opinion on whether they suit the weather, the days and the luggage.
              </p>
              <TripPicker closet={closet} categories={categories} picks={picks} onChange={setPicks} disabled={working} />
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-sm text-default-600">Activities</span>
          {activities.map((a, n) => (
            <div key={n} className="flex gap-2 items-center">
              <Select
                size="sm"
                aria-label="Day"
                className="w-40 shrink-0"
                selectedKeys={[a.date || "any"]}
                onChange={(e) => setActivity(n, { date: e.target.value && e.target.value !== "any" ? e.target.value : null })}
              >
                {[
                  <SelectItem key="any">Any day</SelectItem>,
                  ...dates.map((d) => <SelectItem key={d}>{dayLabel(d)}</SelectItem>),
                ]}
              </Select>
              <Input
                size="sm"
                aria-label="Activity"
                placeholder="Golf, wedding (cocktail attire), hike, client dinner…"
                value={a.text}
                onValueChange={(v) => setActivity(n, { text: v })}
              />
              <Button size="sm" isIconOnly variant="light" aria-label="Remove activity" onPress={() => setActivities((l) => l.filter((_, i) => i !== n))}>
                <FaTimes size={11} />
              </Button>
            </div>
          ))}
          <div>
            <Button size="sm" variant="flat" startContent={<FaPlus size={10} />} onPress={() => setActivities((l) => [...l, { date: null, text: "" }])}>
              Add activity
            </Button>
          </div>
          <p className="text-xs text-default-400">Dinners, tours and tickets already on the trip are included automatically.</p>
        </div>

        <Textarea
          label="Anything else"
          placeholder="Want to wear the new boots; one smart dinner; hotel has laundry…"
          value={request}
          onValueChange={setRequest}
          minRows={2}
        />
        <div className="flex items-center gap-2 flex-wrap">
          <Button color="primary" startContent={!working && <FaMagic size={12} />} onPress={() => generate()} isLoading={working && !tweaking} isDisabled={!trip || working}>
            {working && !tweaking
              ? mode === "PICKED"
                ? "Checking…"
                : "Planning…"
              : mode === "PICKED"
                ? ready?.mode === "PICKED"
                  ? "Check my picks again"
                  : "Check my picks & build looks"
                : ready
                  ? "Plan again from scratch"
                  : "Plan trip looks"}
          </Button>
          {plan && !working && (
            <Button variant="light" color="danger" startContent={<FaTrash size={11} />} onPress={deletePlan}>
              Delete plan
            </Button>
          )}
          {ready && !working && (
            <Button variant="light" onPress={() => setSetupOpen(false)}>
              Hide
            </Button>
          )}
        </div>
        </>)}
      </div>

      {plan?.status === "FAILED" && !working && <p role="alert" className="text-sm text-danger">{plan.error ?? "Planning failed. Try again."}</p>}

      {ready && (
        <div className={`flex flex-col gap-5 ${working ? "opacity-50 pointer-events-none" : ""}`}>
          {ready.context && <p className="text-xs text-default-500">Based on: {ready.context}</p>}

          {weather.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {weather.map((w) => (
                <div key={w.date} className="shrink-0 rounded-lg border border-default-200 bg-content1 px-3 py-2 text-xs min-w-[7.5rem]">
                  <p className="font-medium">{dayLabel(w.date)}</p>
                  <p className="text-default-600">
                    {w.highF}° / {w.lowF}°
                  </p>
                  <p className="text-default-500">
                    {w.summary}
                    {w.precipChance != null && w.precipChance >= 25 ? ` · ${w.precipChance}%` : ""}
                  </p>
                  {w.source === "TYPICAL" && <p className="text-[10px] uppercase tracking-wider text-default-400">Typical</p>}
                </div>
              ))}
            </div>
          )}

          {review && (
            <section
              className={`rounded-xl border p-4 flex flex-col gap-2 ${
                review.verdict === "GOOD" ? "border-success-200 bg-success-50" : review.verdict === "PROBLEMS" ? "border-danger-200 bg-danger-50" : "border-warning-200 bg-warning-50"
              }`}
            >
              <div className="flex items-baseline justify-between gap-2 flex-wrap">
                <h2 className="text-lg font-semibold">Your picks: {TRIP_REVIEW_LABELS[review.verdict]}</h2>
                <Button size="sm" variant="flat" onPress={() => generate()} isDisabled={working}>
                  Check again
                </Button>
              </div>
              <p className="text-sm">{review.summary}</p>
              {review.concerns.length > 0 && (
                <ul className="list-disc pl-5 text-sm text-default-700">
                  {review.concerns.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              )}
              {[
                { list: review.add, label: "Worth adding", act: "Add", has: false },
                { list: review.leaveHome, label: "Could leave at home", act: "Leave home", has: true },
              ].map(({ list, label, act, has }) => {
                const rows = list.map((r) => ({ ...r, item: byId.get(r.itemId) })).filter((r) => r.item && packIds.includes(r.itemId) === has);
                if (!rows.length) return null;
                return (
                  <div key={label} className="flex flex-col gap-1">
                    <span className="text-[11px] uppercase tracking-wider text-default-500">{label}</span>
                    {rows.map((r) => (
                      <div key={r.itemId} className="flex items-center gap-2 text-sm">
                        <button type="button" className="text-left flex-1 min-w-0" onClick={() => onOpenItem(r.item!)}>
                          <span className="font-medium">{r.item!.name}</span>
                          <span className="text-default-500"> · {r.item!.category}</span>
                          {r.why && <span className="block text-xs text-default-600">{r.why}</span>}
                        </button>
                        <Button size="sm" variant="flat" isDisabled={working || editBusy} onPress={() => (has ? removeItem(r.item!) : addItem(r.item!))}>
                          {act}
                        </Button>
                      </div>
                    ))}
                  </div>
                );
              })}
              <p className="text-xs text-default-500">Adding or leaving a piece home changes your picks; looks that wore a removed piece lose it. Check again for a fresh opinion and looks.</p>
            </section>
          )}

          <section className="rounded-xl border border-default-200 bg-content1 p-4 flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-2 flex-wrap">
              <h2 className="text-lg font-semibold">Packing list</h2>
              <div className="flex items-center gap-2">
                <span className="text-xs text-default-500">
                  {pack.reduce((n, p) => n + copiesOf(p), 0)} pieces ·{" "}
                  {pack.reduce((n, p) => n + (packed.has(p.id) ? copiesOf(p) : 0), 0)} packed
                  {ready.capacity === "PIECES" && ready.maxPieces ? ` · limit ${ready.maxPieces}` : ready.capacity ? ` · ${TRIP_CAPACITY_LABELS[ready.capacity as TripCapacity]}` : ""}
                </span>
                <Button size="sm" variant="flat" startContent={<FaPlus size={10} />} onPress={() => setPicker({ kind: "add" })} isDisabled={working}>
                  Add piece
                </Button>
                {pack.length > 0 && (
                  <Button size="sm" variant="flat" startContent={<FaListUl size={11} />} onPress={() => setChecklistOpen(true)}>
                    Add to checklist
                  </Button>
                )}
              </div>
            </div>
            {pack.length > 0 && <p className="text-sm text-default-600 -mt-1">{categoryCountsLabel(categoryCounts(pack, copiesOf, categories))}</p>}
            {packGroups.map(([cat, list]) => (
              <div key={cat}>
                <p className="text-[11px] uppercase tracking-wider text-default-400 mb-1.5">{cat}</p>
                <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-6 gap-2">
                  {list.map((p) => {
                    const k = mainImage(p);
                    const on = packed.has(p.id);
                    return (
                      <div key={p.id} className="min-w-0">
                        <button
                          type="button"
                          onClick={() => onOpenItem(p)}
                          className={`relative block w-full aspect-[3/4] rounded-md overflow-hidden bg-white border ${on ? "border-success opacity-60" : "border-default-200"}`}
                        >
                          {k ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={photoUrl(k, 240)} alt={p.name} loading="lazy" className="w-full h-full object-contain" />
                          ) : (
                            <div className="w-full h-full" style={{ background: p.colorHex ?? undefined }} />
                          )}
                        </button>
                        <label className="flex items-start gap-1.5 mt-1 text-xs leading-tight cursor-pointer">
                          <input type="checkbox" checked={on} onChange={() => togglePacked(p.id)} className="mt-0.5" />
                          <span className={`line-clamp-2 ${on ? "line-through text-default-400" : ""}`}>
                            {p.name}
                          </span>
                        </label>
                        {quantityOf(p) > 1 && (
                          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-default-600">
                            <button type="button" aria-label="Pack one fewer" onClick={() => setPackCopies(p, copiesOf(p) - 1)} disabled={working || editBusy || copiesOf(p) <= 1} className="p-0.5 disabled:opacity-30">
                              <FaMinus size={8} />
                            </button>
                            <span>
                              pack {copiesOf(p)} of {quantityOf(p)}
                            </span>
                            <button type="button" aria-label="Pack one more" onClick={() => setPackCopies(p, copiesOf(p) + 1)} disabled={working || editBusy || copiesOf(p) >= quantityOf(p)} className="p-0.5 disabled:opacity-30">
                              <FaPlus size={8} />
                            </button>
                          </div>
                        )}
                        <div className="mt-1 flex items-center gap-2.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setPicker({ kind: "replace", item: p })}
                            disabled={working || editBusy}
                            title="Replace with a specific piece, in every look"
                            className="flex items-center gap-1 text-primary hover:underline disabled:opacity-50"
                          >
                            <FaExchangeAlt size={9} /> Replace
                          </button>
                          <button
                            type="button"
                            onClick={() => removeItem(p)}
                            disabled={working || editBusy}
                            title="Take it off the list and out of every look"
                            className="flex items-center gap-1 text-default-500 hover:text-danger hover:underline disabled:opacity-50"
                          >
                            <FaMinus size={9} /> Remove
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {pack.length > 0 && packed.size === pack.length && (
              <p className="text-sm text-success flex items-center gap-1.5">
                <FaCheck size={11} /> All packed
              </p>
            )}
          </section>

          {ready.tips && <p className="text-sm text-default-600 rounded-lg bg-default-100 px-3 py-2">{ready.tips}</p>}

          <section className="rounded-xl border border-default-200 bg-content1 p-4 flex flex-col gap-2">
            <h2 className="text-lg font-semibold">Tweak the plan</h2>
            <p className="text-xs text-default-500">Say what to change; everything else stays as it is. Changes are remembered, so planning again from scratch still follows them. Looks you saved stay fixed either way (Unpin to let them change).</p>
            <Textarea
              aria-label="Change to make"
              placeholder="The field jacket is too specific, pack something more low-profile…"
              value={change}
              onValueChange={setChange}
              minRows={2}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && change.trim()) generate(change.trim());
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button color="primary" variant="flat" onPress={() => generate(change.trim())} isLoading={working && tweaking} isDisabled={!change.trim() || working}>
                {working && tweaking ? "Changing…" : "Apply change"}
              </Button>
              {canUndo && (
                <Button variant="light" startContent={<FaUndo size={11} />} onPress={undo}>
                  Undo last change
                </Button>
              )}
            </div>
            {feedback.length > 0 && (
              <div className="flex flex-col gap-1 mt-1">
                <span className="text-[11px] uppercase tracking-wider text-default-400">Changes so far</span>
                {feedback.map((f, n) => (
                  <div key={n} className="flex items-start gap-2 text-sm text-default-600">
                    <span className="flex-1">{f}</span>
                    <button
                      type="button"
                      aria-label="Forget this change"
                      title="Forget this change (the next plan won't follow it)"
                      className="text-default-400 hover:text-danger mt-0.5"
                      onClick={() => plan && savePlan(forgetFeedbackPatch(plan, n))}
                    >
                      <FaTimes size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {looks.map((l, n) => (
              <LookCard
                key={`${ready.generatedAt}-${n}`}
                title={l.date ? `${dayLabel(l.date)} · ${l.title}` : l.title}
                occasion={l.occasion}
                previewImageKey={l.lookId ? lookPreview?.(l.lookId) : null}
                previewCollapsible
                note={l.why}
                itemIds={l.itemIds}
                byId={byId}
                onOpenItem={onOpenItem}
                actions={
                  <>
                    {l.lookId ? (
                      <div className="flex items-center gap-1">
                        <span className="text-xs text-success flex items-center gap-1" title="Saved to Looks; planning again or tweaking keeps it as it is">
                          <FaThumbtack size={10} /> Saved, kept on re-plan
                        </span>
                        <Button size="sm" variant="flat" onPress={() => onOpenLook(l, packIds, (saved) => pinLook(n, saved ?? null))} isDisabled={working}>
                          Open
                        </Button>
                        <Button size="sm" variant="light" onPress={() => pinLook(n, null)} isDisabled={working}>
                          Unpin
                        </Button>
                      </div>
                    ) : (
                      <Button size="sm" variant="flat" color="primary" isDisabled={working} onPress={() => onOpenLook(l, packIds, (saved) => saved && pinLook(n, saved))}>
                        Save as look
                      </Button>
                    )}
                    <label className="ml-auto flex items-center gap-1.5 text-xs text-default-500" title="Move this look to another day; the look already there takes this one's day">
                      Day
                      <select
                        aria-label="Move look to a day"
                        value={l.date ?? ""}
                        disabled={working}
                        onChange={(e) => moveLook(n, e.target.value || null)}
                        className="rounded-md border border-default-200 bg-content1 px-1.5 py-1 text-xs text-foreground"
                      >
                        <option value="">Any day</option>
                        {dates.map((d) => (
                          <option key={d} value={d}>
                            {dayLabel(d)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                }
              />
            ))}
          </div>

          <PackPieceModal
            mode={picker}
            onClose={() => setPicker(null)}
            items={closet}
            packIds={packIds}
            busy={editBusy}
            onPick={(to) => (picker?.kind === "replace" ? replaceItem(picker.item, to) : addItem(to))}
          />

          {trip && (
            <PackChecklistModal
              isOpen={checklistOpen}
              onClose={() => setChecklistOpen(false)}
              tripId={trip.id}
              tripName={trip.name}
              personId={personId}
              personName={personName}
              groups={packGroups}
              copies={copiesOf}
            />
          )}
        </div>
      )}
    </div>
  );
}
