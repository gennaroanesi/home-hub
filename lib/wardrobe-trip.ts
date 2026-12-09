// Trip looks: what to pack for a trip and which outfit to wear for each day
// and activity. Backs the planTripOutfits mutation (wardrobe-suggest
// Lambda) and the Trips tab on /wardrobe.
//
// Flow: loadTripPlanContext() pulls the trip, its reservations, one
// person's owned wardrobe and style brief, and the weather at the
// destination for every trip day (the live forecast when the day is within
// Open-Meteo's 16-day window, otherwise the same dates averaged over the
// last few years). planTripOutfits() hands that to Claude with the
// propose_trip_plan tool and validates the answer against real item ids.
//
// Two ways in (TripPlanMode): SUGGEST, where Claude picks what to pack, and
// PICKED, where the person picked the pieces (and copies) themselves: Claude
// then builds looks only from those, and reviews the picks (TripReview:
// weather, counts for the days, luggage, style) with closet pieces it would
// add and picks it would leave home. `perDay` false asks for a set of
// mix-and-match looks instead of one per day.

import type Anthropic from "@anthropic-ai/sdk";
import { addDaysYmd, categoryLeaf, compareCategories, isWearable, normalizeCategory, quantityOf, ymdInTz, type WardrobeItemLike } from "./wardrobe";
import { listAllPages } from "./list-all";
import { getHouseholdTimezone } from "./household-settings";
import { SUGGEST_MODEL, fetchDayWeather, type DayWeather } from "./wardrobe-suggest";

export const TRIP_CAPACITIES = ["CARRY_ON", "CHECKED", "PIECES"] as const;
export type TripCapacity = (typeof TRIP_CAPACITIES)[number];
export const TRIP_CAPACITY_LABELS: Record<TripCapacity, string> = {
  CARRY_ON: "Carry-on",
  CHECKED: "Checked bag",
  PIECES: "Set number of pieces",
};

// Open-Meteo forecasts 16 days including today.
export const FORECAST_DAYS = 16;
// Years of history averaged for days beyond the forecast window.
export const HISTORY_YEARS = 3;
// Longest trip we plan day by day; longer trips repeat looks anyway.
export const MAX_TRIP_DAYS = 21;

export interface TripActivity {
  date?: string | null; // YYYY-MM-DD, or none for "some time during the trip"
  text: string;
}

export interface TripDayWeather extends DayWeather {
  date: string;
  source: "FORECAST" | "TYPICAL";
}

export interface TripLook {
  date: string | null;
  title: string;
  occasion: string | null;
  itemIds: string[];
  why: string | null;
  // Saved to the closet's looks (homeWardrobeLook). A saved look is pinned:
  // re-planning and tweaks keep it as it is and plan around it.
  lookId?: string | null;
}

export const TRIP_PLAN_MODES = ["SUGGEST", "PICKED"] as const;
export type TripPlanMode = (typeof TRIP_PLAN_MODES)[number];

export const TRIP_REVIEW_VERDICTS = ["GOOD", "GAPS", "PROBLEMS"] as const;
export type TripReviewVerdict = (typeof TRIP_REVIEW_VERDICTS)[number];
export const TRIP_REVIEW_LABELS: Record<TripReviewVerdict, string> = {
  GOOD: "Looks good",
  GAPS: "A few gaps",
  PROBLEMS: "Needs changes",
};

/** Claude's opinion of picked pieces (PICKED mode). */
export interface TripReview {
  verdict: TripReviewVerdict;
  summary: string;
  concerns: string[];
  /** Closet pieces it would add (not picked). */
  add: { itemId: string; why: string | null }[];
  /** Picked pieces it would leave at home. */
  leaveHome: { itemId: string; why: string | null }[];
}

/** What the person picked: the pieces, and copies for items owned several times (only when more than 1). */
export interface TripPicks {
  itemIds: string[];
  copies?: Record<string, number>;
}

export interface TripPlan {
  packItemIds: string[];
  looks: TripLook[];
  tips: string | null;
  /** PICKED mode only. */
  review?: TripReview | null;
}

export interface TripLocation {
  latitude: number;
  longitude: number;
  label: string;
  timezone?: string | null;
}

export interface TripPlanContext {
  person: { id: string; name: string };
  styleNotes: string | null;
  trip: { id: string; name: string; type: string | null; startDate: string; endDate: string; notes: string | null };
  location: TripLocation | null;
  dates: string[];
  weather: TripDayWeather[];
  reservations: { type: string | null; name: string; date: string | null; time: string | null }[];
  items: WardrobeItemLike[]; // owned and wearable only
}

export interface TripPlanOptions {
  capacity: TripCapacity;
  maxPieces?: number | null;
  activities: TripActivity[];
  request?: string | null;
  // Changes asked for on earlier versions ("pack something more low-key
  // than the field jacket"); they still apply when re-planning from scratch.
  feedback?: string[];
  // Set to tweak an existing plan instead of planning from scratch.
  // `current` leaves out the pinned looks; they come in through `pinned`.
  revise?: { current: TripPlan; change: string } | null;
  // Saved looks, kept as they are; the planner builds the rest around them.
  pinned?: TripLook[];
  // PICKED mode: build looks only from these, and review them.
  picked?: TripPicks | null;
  // False: a set of mix-and-match looks, not one per day. Default true.
  perDay?: boolean;
}

/** A plan as saved before a tweak or re-plan, so it can be undone. */
export interface TripPlanSnapshot extends TripPlan {
  feedback: string[];
}

// ── Dates ──────────────────────────────────────────────────────────────────

/** Every YYYY-MM-DD from start to end inclusive, capped at MAX_TRIP_DAYS. */
export function tripDates(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end && out.length < MAX_TRIP_DAYS; d = addDaysYmd(d, 1)) out.push(d);
  return out;
}

/** The same calendar day `yearsBack` years earlier; Feb 29 maps to Feb 28. */
export function sameDayYearsAgo(ymd: string, yearsBack: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const year = y - yearsBack;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const day = m === 2 && d === 29 && !leap ? 28 : d;
  return `${year}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// ── Weather ────────────────────────────────────────────────────────────────

interface ArchiveDaily {
  time?: string[];
  temperature_2m_max?: (number | null)[];
  temperature_2m_min?: (number | null)[];
  precipitation_sum?: (number | null)[];
}

/**
 * Averages past years into one "typical" day per trip date. `years[n]` is
 * the archive response for the trip dates shifted back n+1 years, so index
 * i in each lines up with dates[i]. Rain chance is the share of those years
 * with at least 1 mm of rain that day.
 */
export function typicalWeather(dates: string[], years: ArchiveDaily[]): TripDayWeather[] {
  const out: TripDayWeather[] = [];
  dates.forEach((date, i) => {
    const hi: number[] = [];
    const lo: number[] = [];
    let wet = 0;
    let seen = 0;
    for (const y of years) {
      const h = y.temperature_2m_max?.[i];
      const l = y.temperature_2m_min?.[i];
      if (h == null || l == null) continue;
      hi.push(h);
      lo.push(l);
      seen++;
      if ((y.precipitation_sum?.[i] ?? 0) >= 1) wet++;
    }
    if (!seen) return;
    const avg = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
    const precipChance = Math.round((wet / seen) * 100);
    out.push({
      date,
      source: "TYPICAL",
      highF: avg(hi),
      lowF: avg(lo),
      precipChance,
      summary: precipChance >= 50 ? "Often rainy" : precipChance >= 25 ? "Some rainy days" : "Usually dry",
    });
  });
  return out;
}

async function fetchArchive(
  loc: TripLocation,
  start: string,
  end: string,
  tz: string,
  fetchImpl: typeof fetch,
): Promise<ArchiveDaily | null> {
  const url = new URL("https://archive-api.open-meteo.com/v1/archive");
  url.searchParams.set("latitude", String(loc.latitude));
  url.searchParams.set("longitude", String(loc.longitude));
  url.searchParams.set("daily", "temperature_2m_max,temperature_2m_min,precipitation_sum");
  url.searchParams.set("temperature_unit", "fahrenheit");
  url.searchParams.set("timezone", tz);
  url.searchParams.set("start_date", start);
  url.searchParams.set("end_date", end);
  try {
    const res = await fetchImpl(url.href, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return ((await res.json()) as { daily?: ArchiveDaily }).daily ?? null;
  } catch {
    return null;
  }
}

/**
 * Weather for each trip date: the forecast for days inside the 16-day
 * window, the multi-year average for the rest (and for any forecast day
 * that comes back empty).
 */
export async function fetchTripWeather(
  dates: string[],
  loc: TripLocation,
  today: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TripDayWeather[]> {
  if (!dates.length) return [];
  const tz = loc.timezone || "auto";
  const lastForecast = addDaysYmd(today, FORECAST_DAYS - 1);
  const byDate = new Map<string, TripDayWeather>();

  const forecastDays = dates.filter((d) => d >= today && d <= lastForecast);
  const forecasts = await Promise.all(forecastDays.map((d) => fetchDayWeather(d, tz, loc, fetchImpl)));
  forecastDays.forEach((d, i) => {
    const w = forecasts[i];
    if (w) byDate.set(d, { ...w, date: d, source: "FORECAST" });
  });

  const rest = dates.filter((d) => !byDate.has(d));
  if (rest.length) {
    // One archive call per past year covering the whole trip span, then
    // pick out the days that still need weather.
    const first = dates[0];
    const last = dates[dates.length - 1];
    const years = await Promise.all(
      Array.from({ length: HISTORY_YEARS }, (_, n) =>
        fetchArchive(loc, sameDayYearsAgo(first, n + 1), sameDayYearsAgo(last, n + 1), tz, fetchImpl),
      ),
    );
    const typical = typicalWeather(dates, years.filter((y): y is ArchiveDaily => !!y));
    for (const t of typical) if (!byDate.has(t.date)) byDate.set(t.date, t);
  }
  return dates.map((d) => byDate.get(d)).filter((w): w is TripDayWeather => !!w);
}

export function describeTripDay(w: TripDayWeather): string {
  const rain = w.precipChance != null && w.precipChance >= 25 ? `, ${w.precipChance}% rain` : "";
  const src = w.source === "TYPICAL" ? " (typical for the date)" : "";
  return `${w.summary}, ${w.highF}°F / ${w.lowF}°F${rain}${src}`;
}

// ── Context ────────────────────────────────────────────────────────────────

type Loc = { city?: string | null; country?: string | null; latitude?: number | null; longitude?: number | null; timezone?: string | null } | null | undefined;

function toTripLocation(l: Loc): TripLocation | null {
  if (l?.latitude == null || l.longitude == null) return null;
  return {
    latitude: l.latitude,
    longitude: l.longitude,
    // City often already ends with the country ("Seattle, United States").
    label:
      (l.city && l.country && l.city.includes(l.country) ? l.city : [l.city, l.country].filter(Boolean).join(", ")) ||
      "Destination",
    timezone: l.timezone ?? null,
  };
}

/**
 * Where to look up weather: the trip's destination, else the first hotel,
 * else where the first leg lands.
 */
export function resolveTripLocation(
  trip: { destination?: Loc },
  reservations: { type?: string | null; location?: Loc; startAt?: string | null }[],
  legs: { toLocation?: Loc; departAt?: string | null; sortOrder?: number | null }[],
): TripLocation | null {
  const dest = toTripLocation(trip.destination);
  if (dest) return dest;
  const hotel = reservations
    .filter((r) => r.type === "HOTEL")
    .sort((a, b) => (a.startAt ?? "").localeCompare(b.startAt ?? ""))
    .map((r) => toTripLocation(r.location))
    .find(Boolean);
  if (hotel) return hotel;
  return (
    legs
      .slice()
      .sort((a, b) => (a.departAt ?? "").localeCompare(b.departAt ?? "") || (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((l) => toTripLocation(l.toLocation))
      .find(Boolean) ?? null
  );
}

/**
 * Loads everything the trip planner needs. `client` is an Amplify data
 * client (typed `any` for the same reason as lib/wardrobe-suggest.ts).
 */
export async function loadTripPlanContext(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any,
  args: { tripId: string; personId: string; fetchImpl?: typeof fetch },
): Promise<TripPlanContext> {
  const { data: trip } = await client.models.homeTrip.get({ id: args.tripId });
  if (!trip) throw new Error("Trip not found");
  const { data: person } = await client.models.homePerson.get({ id: args.personId });
  if (!person) throw new Error("Person not found");

  const [profiles, items, reservations, legs, tz] = await Promise.all([
    listAllPages<{ personId: string; styleNotes?: string | null }>(client.models.homeWardrobeProfile, {
      filter: { personId: { eq: args.personId } },
    }),
    listAllPages<WardrobeItemLike & { ownerPersonId: string }>(client.models.homeWardrobeItem, {
      filter: { ownerPersonId: { eq: args.personId } },
    }),
    listAllPages<{ type?: string | null; name: string; startAt?: string | null; location?: Loc }>(
      client.models.homeTripReservation,
      { filter: { tripId: { eq: args.tripId } } },
    ),
    listAllPages<{ toLocation?: Loc; departAt?: string | null; sortOrder?: number | null }>(client.models.homeTripLeg, {
      filter: { tripId: { eq: args.tripId } },
    }),
    getHouseholdTimezone(client),
  ]);

  const dates = tripDates(trip.startDate, trip.endDate);
  const location = resolveTripLocation(trip, reservations, legs);
  const today = ymdInTz(new Date(), tz);
  const weather = location ? await fetchTripWeather(dates, location, today, args.fetchImpl) : [];

  return {
    person: { id: person.id, name: person.name },
    styleNotes: profiles[0]?.styleNotes ?? null,
    trip: {
      id: trip.id,
      name: trip.name,
      type: trip.type ?? null,
      startDate: trip.startDate,
      endDate: trip.endDate,
      notes: trip.notes ?? null,
    },
    location,
    dates,
    weather,
    // Reservation times are local wall-clock with a placeholder "Z" (see
    // homeTripReservation in the schema), so slice the string, don't parse it.
    reservations: reservations
      .filter((r) => r.type !== "CAR_RENTAL")
      .sort((a, b) => (a.startAt ?? "").localeCompare(b.startAt ?? ""))
      .map((r) => ({
        type: r.type ?? null,
        name: r.name,
        date: r.startAt?.slice(0, 10) ?? null,
        time: r.startAt && r.type !== "HOTEL" ? r.startAt.slice(11, 16) : null,
      })),
    items: items.filter(isWearable),
  };
}

// ── Prompt ─────────────────────────────────────────────────────────────────

export function capacityRule(capacity: TripCapacity, maxPieces?: number | null): string {
  switch (capacity) {
    case "CARRY_ON":
      return "Carry-on only: pack light, about 10–14 pieces in total, at most 2 pairs of shoes in the bag. The travel-day outfit is worn, so it doesn't take bag space, but it still counts toward the looks.";
    case "CHECKED":
      return "Checked bag: room for a fuller wardrobe, up to about 25 pieces and 4 pairs of shoes. Still favour pieces that mix across several looks.";
    case "PIECES":
      return `Hard limit: pack at most ${Math.max(1, maxPieces ?? 12)} pieces in total, counting every garment, pair of shoes and accessory, including what's worn on the travel day.`;
  }
}

function itemLine(i: WardrobeItemLike): string {
  const bits = [
    i.category,
    [i.brand, i.name].filter(Boolean).join(" "),
    i.color && `color: ${i.color}`,
    i.fabric && `fabric: ${i.fabric}`,
    i.season && i.season !== "ALL" && `season: ${i.season.toLowerCase()}`,
    i.formality && `formality: ${i.formality.toLowerCase().replace("_", " ")}`,
    quantityOf(i) > 1 && `owns ${quantityOf(i)} identical copies`,
    i.notes && `notes: ${i.notes.slice(0, 100)}`,
  ].filter(Boolean);
  return `- [${i.id}] ${bits.join(" | ")}`;
}

export function buildTripPrompt(ctx: TripPlanContext, opts: TripPlanOptions): { system: string; user: string } {
  const picked = opts.picked?.itemIds.length ? opts.picked : null;
  const perDay = opts.perDay !== false;
  const system = [
    `You are a personal stylist packing for ${ctx.person.name}'s trip, using only clothes they own.`,
    "Rules:",
    "- Use only item ids from the wardrobe list. Never invent items.",
    picked
      ? "- The person already chose what to pack (the Picked list). Build every look only from picked pieces; never put an unpicked piece in a look. packItemIds is exactly the picked list. Then review the picks honestly in `review`: does the selection suit each day's weather and the activities, are there enough tops, bottoms, layers and shoes for the number of days (counting copies), does it fit the luggage, does it follow the style brief. In `review.add` name specific closet pieces (from the wardrobe, not picked) that would fix a gap; in `review.leaveHome` name picked pieces that aren't needed or don't suit the trip. Keep it practical; don't pad the lists."
      : "- First pick a compact capsule to pack (packItemIds), then build the looks only from that capsule.",
    perDay
      ? "- Plan one look per day (date set), plus a separate look for each activity or reservation that needs different clothes (dinner out, golf, a wedding, a hike). The first day's look is what's worn while travelling: comfortable, with the bulkiest shoes and outerwear."
      : "- Don't plan day by day: give a set of mix-and-match looks with no date (about one for every two days of the trip, between 3 and 8, covering the different weather), plus a separate look, dated when it's known, for each activity or reservation that needs different clothes. Title the first one for travelling.",
    "- Every look is complete: a top, a bottom and shoes, plus a layer or outerwear when the weather calls for it.",
    "- Dress for each day's weather: no heavy wool above ~80°F, a layer below ~60°F, rain-proof shoes and outerwear when rain is likely.",
    "- Maximise reuse: each bottom, shoe and layer should appear in several looks. Repeat looks rather than over-pack.",
    "- An item with several identical copies can be worn on as many days as there are copies (a fresh one each day). Each copy packed counts as a piece toward the luggage limit.",
    "- Match formality to the activity and the trip type.",
    "- Golf-category items (Golf and its sub-categories, e.g. \"Golf: Polos\") are only for golf.",
    picked ? "- If the picks break the luggage limit, say so in `review` (and what to drop) rather than dropping them yourself." : "- Respect the luggage limit.",
    picked
      ? "- The request says what the trip needs (places, occasions, counts like '3-4 t-shirts', pieces they'd like to bring). Check the picks against it. Where it asks for something the picks don't cover, don't use unpicked pieces: say so in `review.concerns` and put the closest closet pieces in `review.add`. Build the looks from the picks anyway, as well as they allow."
      : "- The request is an instruction, not a suggestion: a piece it names (even as 'consider' or 'ideally') is packed and worn in at least one look, and its counts (pairs of bottoms, number of tops…) replace the luggage defaults. Make room by dropping something else. Leave a named piece out only when the weather makes it unwearable, and then say so in `tips`.",
    "- `why` is one sentence naming the pieces by their brand and name exactly as listed in the wardrobe; never rename or nickname them. `tips` is two or three short sentences: what to wear on the plane, anything missing from the closet that the trip needs, and what to leave at home.",
    ctx.styleNotes ? `\nThis person's style brief (follow it):\n${ctx.styleNotes}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const weatherByDate = new Map(ctx.weather.map((w) => [w.date, w]));
  const days = ctx.dates.map((d) => {
    const w = weatherByDate.get(d);
    return `- ${d}: ${w ? describeTripDay(w) : "weather unknown"}`;
  });
  const activities = opts.activities.filter((a) => a.text.trim());
  const feedback = (opts.feedback ?? []).map((f) => f.trim()).filter(Boolean);
  const revise = opts.revise?.change.trim() ? opts.revise : null;
  const pinned = opts.pinned ?? [];
  const user = [
    `Trip: ${ctx.trip.name}${ctx.trip.type ? ` (${ctx.trip.type.toLowerCase()})` : ""}, ${ctx.trip.startDate} to ${ctx.trip.endDate}`,
    ctx.location ? `Destination: ${ctx.location.label}` : "Destination: unknown",
    ctx.trip.notes ? `Trip notes: ${ctx.trip.notes.slice(0, 400)}` : "",
    `Luggage: ${capacityRule(opts.capacity, opts.maxPieces)}`,
    `\nDays and weather:\n${days.join("\n")}`,
    activities.length
      ? `\nActivities:\n${activities.map((a) => `- ${a.date ? `${a.date}: ` : "Some day: "}${a.text.trim()}`).join("\n")}`
      : "",
    ctx.reservations.length
      ? `\nReservations:\n${ctx.reservations
          .map((r) => `- ${r.date ?? "?"}${r.time ? ` ${r.time}` : ""}: ${r.type ? `${r.type.toLowerCase()} ` : ""}${r.name}`)
          .join("\n")}`
      : "",
    opts.request?.trim()
      ? picked
        ? `\nWhat the trip needs (check the picks against it):\n${opts.request.trim()}`
        : `\nRequest (follow it; pieces it names go in the plan):\n${opts.request.trim()}`
      : "",
    pinned.length ? pinnedBlock(ctx, pinned) : "",
    picked ? pickedBlock(ctx, picked) : "",
    feedback.length ? `\nFeedback on earlier versions of this plan (still applies):\n${feedback.map((f) => `- ${f}`).join("\n")}` : "",
    `\nWardrobe:\n${ctx.items.map(itemLine).join("\n")}`,
    revise
      ? revisionBlock(ctx, revise.current, revise.change)
      : picked
        ? "\nReview the picks and build the looks from them with the propose_trip_plan tool (include `review`)."
        : "\nPlan the trip with the propose_trip_plan tool.",
  ]
    .filter(Boolean)
    .join("\n");

  return { system, user };
}

function namer(ctx: TripPlanContext) {
  const byId = new Map(ctx.items.map((i) => [i.id, i]));
  const name = (id: string) => {
    const i = byId.get(id);
    return i ? `[${id}] ${[i.brand, i.name].filter(Boolean).join(" ")}` : null;
  };
  const names = (ids: string[]) => ids.map(name).filter(Boolean).join("; ");
  return { names, look: (l: TripLook) => `- ${l.date ?? "Any day"} · ${l.title}${l.occasion ? ` (${l.occasion})` : ""}: ${names(l.itemIds)}` };
}

// Looks the person saved: fixed, and not returned by the model (mergePinned adds them back).
function pinnedBlock(ctx: TripPlanContext, pinned: TripLook[]): string {
  const { look } = namer(ctx);
  return [
    "\nAlready decided (saved looks; keep them exactly as they are):",
    ...pinned.map(look),
    "Don't return these looks and don't plan another look for the same day and occasion. Their pieces are packed: count them toward the luggage limit and reuse them in other looks where it makes sense.",
  ].join("\n");
}

// The pieces the person chose (PICKED mode), with how they add up by category.
function pickedBlock(ctx: TripPlanContext, picked: TripPicks): string {
  const byId = new Map(ctx.items.map((i) => [i.id, i]));
  const chosen = picked.itemIds.map((id) => byId.get(id)).filter((i): i is WardrobeItemLike => !!i);
  const copies = (i: WardrobeItemLike) => pickedCopies(i, picked);
  return [
    `\nPicked to pack (${chosen.reduce((n, i) => n + copies(i), 0)} pieces: ${categoryCounts(chosen, copies).map(([c, n]) => `${n} ${c}`).join(", ")}):`,
    ...chosen.map((i) => `- [${i.id}] ${i.category} | ${[i.brand, i.name].filter(Boolean).join(" ")}${copies(i) > 1 ? ` | packing ${copies(i)} copies` : ""}`),
  ].join("\n");
}

// The current plan plus the change asked for: a tweak, not a fresh plan.
function revisionBlock(ctx: TripPlanContext, current: TripPlan, change: string): string {
  const { names, look } = namer(ctx);
  const looks = current.looks.map(look);
  return [
    "\nCurrent plan:",
    `Packing list: ${names(current.packItemIds)}`,
    `Looks:\n${looks.join("\n")}`,
    current.tips ? `Tips: ${current.tips}` : "",
    `\nChange requested: ${change.trim()}`,
    "Revise the current plan to make this change. Keep everything the change doesn't touch exactly as it is: the same looks, days, titles and pieces. When you swap a piece, swap it in every look that used it and drop it from the packing list. Stay within the luggage limit and the rules. Update `why` for looks that changed and `tips` if they no longer fit.",
    "Return the whole revised plan (without the saved looks, if any) with the propose_trip_plan tool.",
  ]
    .filter(Boolean)
    .join("\n");
}

export const PROPOSE_TRIP_PLAN_TOOL: Anthropic.Tool = {
  name: "propose_trip_plan",
  description: "Return the packing list and the looks for the trip.",
  input_schema: {
    type: "object",
    properties: {
      packItemIds: { type: "array", items: { type: "string" }, description: "Every wardrobe item id to pack or wear on the way" },
      looks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            date: { type: "string", description: "YYYY-MM-DD, or empty for a look not tied to a day" },
            title: { type: "string", description: "Short name, e.g. 'Travel day' or 'Dinner in the old town'" },
            occasion: { type: "string" },
            itemIds: { type: "array", items: { type: "string" } },
            why: { type: "string" },
          },
          required: ["title", "itemIds"],
        },
      },
      tips: { type: "string" },
      review: {
        type: "object",
        description: "Only when the person picked the pieces: your opinion of the picks.",
        properties: {
          verdict: { type: "string", enum: ["GOOD", "GAPS", "PROBLEMS"], description: "GOOD: ready to go. GAPS: works, but something's missing or thin. PROBLEMS: doesn't fit the weather, the activities or the luggage." },
          summary: { type: "string", description: "One or two sentences, plainly." },
          concerns: { type: "array", items: { type: "string" }, description: "Specific issues, e.g. 'Only 2 t-shirts for 6 warm days', 'No rain layer and Thursday looks wet'." },
          add: {
            type: "array",
            items: { type: "object", properties: { itemId: { type: "string" }, why: { type: "string" } }, required: ["itemId"] },
            description: "Closet pieces (not picked) worth adding.",
          },
          leaveHome: {
            type: "array",
            items: { type: "object", properties: { itemId: { type: "string" }, why: { type: "string" } }, required: ["itemId"] },
            description: "Picked pieces to leave at home.",
          },
        },
        required: ["verdict", "summary"],
      },
    },
    required: ["packItemIds", "looks"],
  },
};

// ── Validation ─────────────────────────────────────────────────────────────

/**
 * Keeps only owned item ids, drops looks with fewer than two real pieces,
 * and makes sure everything a look uses is on the packing list.
 */
/**
 * Copies of an item to pack: one per day it's worn (undated looks count as
 * one more day), capped at the copies owned and never below one.
 */
export function packCount(
  item: { id: string; quantity?: number | null },
  looks: Pick<TripLook, "date" | "itemIds">[],
  // planPicks(row): a PICKED plan's picks, or a suggested plan's hand-set copies.
  picks?: TripPicks | null,
): number {
  // Copies set by hand (My picks' − / +, the pack list's) win in either mode.
  const set = picks?.copies?.[item.id];
  if (set != null || picks?.itemIds.includes(item.id)) return pickedCopies(item, picks);
  const days = new Set<string>();
  let undated = 0;
  for (const l of looks) {
    if (!l.itemIds.includes(item.id)) continue;
    if (l.date) days.add(l.date);
    else undated++;
  }
  return Math.max(1, Math.min(quantityOf(item), days.size + undated));
}

export function parseTripPlan(raw: unknown, ctx: Pick<TripPlanContext, "items" | "dates">, picked?: TripPicks | null): TripPlan {
  const ownedAll = new Set(ctx.items.map((i) => i.id));
  const pick = picked?.itemIds.length ? picked.itemIds.filter((id) => ownedAll.has(id)) : null;
  // With picks, looks may only use picked pieces.
  const owned = pick ? new Set(pick) : ownedAll;
  const days = new Set(ctx.dates);
  const r = (raw ?? {}) as { packItemIds?: unknown; looks?: unknown; tips?: unknown; review?: unknown };
  const ids = (v: unknown) => {
    const list = Array.isArray(v) ? v.map(String) : [];
    return list.filter((id, n) => owned.has(id) && list.indexOf(id) === n);
  };

  const looks: TripLook[] = [];
  for (const l of (Array.isArray(r.looks) ? r.looks : []) as Record<string, unknown>[]) {
    const itemIds = ids(l.itemIds);
    if (itemIds.length < 2) continue;
    const date = typeof l.date === "string" && days.has(l.date) ? l.date : null;
    looks.push({
      date,
      title: typeof l.title === "string" && l.title.trim() ? l.title.trim() : "Look",
      occasion: typeof l.occasion === "string" && l.occasion.trim() ? l.occasion.trim() : null,
      itemIds,
      why: typeof l.why === "string" ? l.why : null,
    });
  }
  // Day looks in date order, undated ones last; stable otherwise.
  looks.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));

  // With picks, the packing list is the picks, whatever came back.
  const pack = pick ? [...pick] : ids(r.packItemIds);
  for (const l of looks) for (const id of l.itemIds) if (!pack.includes(id)) pack.push(id);

  return {
    packItemIds: pack,
    looks,
    tips: typeof r.tips === "string" && r.tips.trim() ? r.tips.trim() : null,
    ...(pick ? { review: parseTripReview(r.review, ownedAll, new Set(pick)) } : {}),
  };
}

/**
 * The review of picked pieces, kept to real ids: additions must be owned and
 * not picked, leave-at-homes must be picked. A missing or garbled review
 * still reads as one, so the person sees that nothing came back.
 */
export function parseTripReview(raw: unknown, owned: Set<string>, picked: Set<string>): TripReview {
  const r = (raw ?? {}) as Record<string, unknown>;
  const verdict = (TRIP_REVIEW_VERDICTS as readonly string[]).includes(String(r.verdict)) ? (r.verdict as TripReviewVerdict) : "GAPS";
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const refs = (v: unknown, ok: (id: string) => boolean) => {
    const out: { itemId: string; why: string | null }[] = [];
    for (const x of (Array.isArray(v) ? v : []) as Record<string, unknown>[]) {
      const id = String(x?.itemId ?? "");
      if (ok(id) && !out.some((o) => o.itemId === id)) out.push({ itemId: id, why: text(x?.why) });
    }
    return out;
  };
  return {
    verdict,
    summary: text(r.summary) ?? "No review came back; the looks below use your picks.",
    concerns: (Array.isArray(r.concerns) ? r.concerns : []).map(text).filter((x): x is string => !!x),
    add: refs(r.add, (id) => owned.has(id) && !picked.has(id)),
    leaveHome: refs(r.leaveHome, (id) => picked.has(id)),
  };
}

// ── Picks and counts ───────────────────────────────────────────────────────

/** Copies of a picked item to pack: what the person chose, within what they own; at least 1. */
export function pickedCopies(item: { id: string; quantity?: number | null }, picks: TripPicks | null | undefined): number {
  const n = picks?.copies?.[item.id] ?? 1;
  return Math.max(1, Math.min(quantityOf(item), Math.floor(n)));
}

/**
 * How the pieces add up by category, counting copies: [["T-Shirts", 4],
 * ["Jeans", 3]], in the order categories first appear. A sub-category is
 * named by its own name ("Polos" for "Tops: Polos") unless another one in
 * the list has the same name ("Golf: Polos" next to "Tops: Polos").
 */
export function categoryCounts<T extends { id: string; category?: string | null }>(
  items: T[],
  copies: (item: T) => number = () => 1,
  // The closet's configured order (compareCategories); without it, the order categories first appear.
  categories?: string[],
): [string, number][] {
  const m = new Map<string, number>();
  for (const it of items) {
    const c = normalizeCategory(it.category ?? "") || "Other";
    m.set(c, (m.get(c) ?? 0) + copies(it));
  }
  const leaves = [...m.keys()].map((c) => categoryLeaf(c).toLowerCase());
  const entries = Array.from(m.entries());
  if (categories) entries.sort(([a], [b]) => compareCategories(categories)(a, b));
  return entries.map(([c, n]) => {
    const leaf = categoryLeaf(c);
    return [leaves.filter((l) => l === leaf.toLowerCase()).length > 1 ? c : leaf, n];
  });
}

/** "4 T-Shirts · 3 Jeans · 2 Shoes". */
export function categoryCountsLabel(counts: [string, number][]): string {
  return counts.map(([c, n]) => `${n} ${c}`).join(" · ");
}

/**
 * What packCount reads from a saved plan: a PICKED plan's picks; a suggested
 * plan's copies set by hand on the pack list (pickedCopies, no picks).
 */
export function planPicks(row: { mode?: string | null; pickedItemIds?: (string | null)[] | null; pickedCopies?: unknown }): TripPicks {
  const picks = picksOf(row);
  return row.mode === "PICKED" ? picks : { itemIds: [], copies: picks.copies };
}

/** Picks as saved on the plan row (pickedItemIds + pickedCopies AWSJSON). */
export function picksOf(row: { pickedItemIds?: (string | null)[] | null; pickedCopies?: unknown }): TripPicks {
  return { itemIds: (row.pickedItemIds ?? []).filter((x): x is string => !!x), copies: parseJsonField<Record<string, number>>(row.pickedCopies, {}) };
}

/**
 * Puts the saved looks back into a plan the model made around them: drops
 * any model look that duplicates one (same day and title, or same day and
 * pieces) and packs their pieces.
 */
export function mergePinned(plan: TripPlan, pinned: TripLook[]): TripPlan {
  if (!pinned.length) return plan;
  const key = (l: TripLook) => `${l.date ?? ""}|${l.title.trim().toLowerCase()}`;
  const pieces = (l: TripLook) => `${l.date ?? ""}|${[...l.itemIds].sort().join(",")}`;
  const taken = new Set(pinned.flatMap((l) => [key(l), pieces(l)]));
  const looks = [...pinned, ...plan.looks.filter((l) => !taken.has(key(l)) && !taken.has(pieces(l)))];
  looks.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  const pack = [...plan.packItemIds];
  for (const l of pinned) for (const id of l.itemIds) if (!pack.includes(id)) pack.push(id);
  return { ...plan, packItemIds: pack, looks };
}

// ── Direct edits ───────────────────────────────────────────────────────────

type PieceName = Pick<WardrobeItemLike, "id" | "brand" | "name">;

function pieceLabel(i: PieceName): string {
  return [i.brand, i.name].filter(Boolean).join(" ");
}

// Swaps the old piece's name for the new one in a `why` sentence, trying
// "brand name" first and the bare name after; untouched when neither appears.
function renamePiece(why: string | null, from: PieceName, to: PieceName): string | null {
  if (!why) return why;
  for (const old of [pieceLabel(from), from.name]) {
    if (!old) continue;
    const re = new RegExp(old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    if (re.test(why)) return why.replace(re, pieceLabel(to));
  }
  return why;
}

/**
 * Replaces one piece with another everywhere in the plan, with no model
 * call: the packing list and every look that wore it. Saved (pinned) looks
 * are left as they are, since the closet is their source of truth; the old
 * piece stays on the packing list while one of them still wears it.
 */
export function swapTripPlanItem(plan: TripPlan, from: PieceName, to: PieceName): { plan: TripPlan; changedLooks: number; pinnedKept: number } {
  if (from.id === to.id) return { plan, changedLooks: 0, pinnedKept: 0 };
  const replace = (ids: string[]) => {
    const out: string[] = [];
    for (const id of ids) {
      const next = id === from.id ? to.id : id;
      if (!out.includes(next)) out.push(next);
    }
    return out;
  };
  let changedLooks = 0;
  let pinnedKept = 0;
  const looks = plan.looks.map((l) => {
    if (!l.itemIds.includes(from.id)) return l;
    if (l.lookId) {
      pinnedKept++;
      return l;
    }
    changedLooks++;
    return { ...l, itemIds: replace(l.itemIds), why: renamePiece(l.why, from, to) };
  });
  const packItemIds = replace(plan.packItemIds);
  if (pinnedKept && !packItemIds.includes(from.id)) packItemIds.push(from.id);
  return { plan: { ...plan, packItemIds, looks }, changedLooks, pinnedKept };
}

/**
 * Drops a piece from the packing list and every look that wore it. Saved
 * (pinned) looks keep it, and then so does the packing list. Looks are kept
 * even when they get thin; the person chose this.
 */
export function removeTripPlanItem(plan: TripPlan, id: string): { plan: TripPlan; changedLooks: number; pinnedKept: number } {
  let changedLooks = 0;
  let pinnedKept = 0;
  const looks = plan.looks.map((l) => {
    if (!l.itemIds.includes(id)) return l;
    if (l.lookId) {
      pinnedKept++;
      return l;
    }
    changedLooks++;
    return { ...l, itemIds: l.itemIds.filter((x) => x !== id) };
  });
  const packItemIds = pinnedKept ? plan.packItemIds : plan.packItemIds.filter((x) => x !== id);
  return { plan: { ...plan, packItemIds, looks }, changedLooks, pinnedKept };
}

/** Puts a piece on the packing list (not in any look); a no-op when it's already there. */
export function addTripPlanItem(plan: TripPlan, id: string): TripPlan {
  return plan.packItemIds.includes(id) ? plan : { ...plan, packItemIds: [...plan.packItemIds, id] };
}

/**
 * Moves look `n` to another day (null = not tied to a day). When that day
 * already has a look, the first one there takes the moved look's old day, so
 * two day looks swap. Looks come back in date order, like parseTripPlan's.
 */
export function moveTripLook(plan: TripPlan, n: number, date: string | null): { plan: TripPlan; swappedWith: TripLook | null } {
  const look = plan.looks[n];
  if (!look || look.date === date) return { plan, swappedWith: null };
  const other = date ? plan.looks.find((l, i) => i !== n && l.date === date) ?? null : null;
  const looks = plan.looks.map((l, i) => (i === n ? { ...l, date } : l === other ? { ...l, date: look.date } : l));
  looks.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  return { plan: { ...plan, looks }, swappedWith: other };
}

export function tripContextLine(ctx: TripPlanContext): string {
  const where = ctx.location?.label ?? "unknown destination";
  if (!ctx.weather.length) return `${where}; weather unavailable`;
  const hi = Math.max(...ctx.weather.map((w) => w.highF));
  const lo = Math.min(...ctx.weather.map((w) => w.lowF));
  const typical = ctx.weather.some((w) => w.source === "TYPICAL");
  return `${where}; ${lo}–${hi}°F${typical ? " (some days from past years' averages)" : ""}`;
}

// ── Call ───────────────────────────────────────────────────────────────────

/**
 * Why an answer gave no usable looks, in words for the model (on the retry)
 * and for the person (when the retry fails too). Null when it did.
 */
export function tripPlanProblem(
  msg: { stop_reason?: string | null; content: Array<{ type: string; text?: string; input?: unknown }> },
  plan: TripPlan,
  picked: TripPicks | null | undefined,
): string | null {
  if (plan.looks.length) return null;
  if (msg.stop_reason === "max_tokens") return "The answer ran past the length limit before the plan was finished.";
  const block = msg.content.find((b) => b.type === "tool_use");
  if (!block) {
    const text = msg.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join(" ").replace(/\s+/g, " ").trim();
    return text ? `The stylist answered in words instead of a plan: "${text.slice(0, 400)}${text.length > 400 ? "…" : ""}"` : "No plan came back.";
  }
  const raw = (block.input ?? {}) as { looks?: unknown };
  const n = Array.isArray(raw.looks) ? raw.looks.length : 0;
  if (!n) return "The plan came back with no looks.";
  return picked
    ? `All ${n} looks used pieces that weren't picked (or fewer than two picked pieces), so none could be kept.`
    : `None of the ${n} looks had at least two pieces from the closet.`;
}

export async function planTripOutfits(
  anthropic: Anthropic,
  ctx: TripPlanContext,
  opts: TripPlanOptions & { model?: string },
): Promise<{ plan: TripPlan; context: string; problem?: string | null }> {
  if (ctx.items.length < 3) {
    return { plan: { packItemIds: [], looks: [], tips: null }, context: "Add more items to the wardrobe first." };
  }
  const { system, user } = buildTripPrompt(ctx, opts);
  // A tweak isn't held to the picks: the change may add a piece.
  const picked = opts.revise ? null : opts.picked;
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: user }];
  const ask = () =>
    anthropic.messages.create({
      model: opts.model ?? SUGGEST_MODEL,
      // Long trips with a review need room; a cut-off tool call is lost.
      max_tokens: 12000,
      system,
      messages,
      tools: [PROPOSE_TRIP_PLAN_TOOL],
      // Same as the outfit suggester: Sonnet 5.5 rejects forced tool_choice,
      // and the prompt's last line names the tool.
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
    });
  const parse = (msg: Anthropic.Message) => {
    const block = msg.content.find((b) => b.type === "tool_use");
    return mergePinned(parseTripPlan(block && "input" in block ? block.input : null, ctx, picked), opts.pinned ?? []);
  };

  let msg = await ask();
  let plan = parse(msg);
  let problem = tripPlanProblem(msg, plan, picked);
  if (problem) {
    // One more turn, saying what went wrong.
    console.warn("[wardrobe-trip] retrying:", problem, "stop:", msg.stop_reason);
    const fix = `${problem} Use the propose_trip_plan tool now with a complete plan${picked ? "; every look only from the picked pieces (by their ids), and anything missing goes in `review`" : ""}. Keep \`why\` and \`tips\` short.`;
    const block = msg.content.find((b) => b.type === "tool_use");
    messages.push({ role: "assistant", content: msg.content });
    messages.push({
      role: "user",
      // A tool call must be answered with its result before anything else.
      content: block && block.type === "tool_use" ? [{ type: "tool_result", tool_use_id: block.id, content: fix, is_error: true }] : fix,
    });
    msg = await ask();
    plan = parse(msg);
    problem = tripPlanProblem(msg, plan, picked);
    if (problem) console.warn("[wardrobe-trip] still no looks:", problem, "stop:", msg.stop_reason);
  }
  return { plan, context: tripContextLine(ctx), problem };
}

/** Tolerates the AWSJSON round trip: a JSON string or the parsed value. */
export function parseJsonField<T>(v: unknown, fallback: T): T {
  if (v == null) return fallback;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}
