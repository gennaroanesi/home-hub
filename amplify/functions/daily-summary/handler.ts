import type { Handler } from "aws-lambda";
import Anthropic from "@anthropic-ai/sdk";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/daily-summary";
import type { Schema } from "../../data/resource";
import { HassClient } from "../hass-sync/hass-client.js";
import { nextTimedFire } from "../../../lib/reminders.js";
import {
  DEFAULT_ICAO,
  getMorningWeatherBriefing,
  type ParsedMetar,
  type ParsedTaf,
  type FlyingDetection,
} from "../../../lib/aviation-weather.js";
import {
  getHouseholdTimezone,
  resolveReminderTimezone,
} from "../../../lib/household-settings.js";
import { sendExpoPush, type ExpoPushMessage } from "../../../lib/expo-push.js";
import { careUrgency, gestationalAge } from "../../../lib/pregnancy.js";
import { isHouseholdMember } from "../../../lib/household.js";
import { listAllPages } from "../../../lib/list-all.js";
import { eventsFor, type FeedSettings } from "../../../lib/calendar-feeds.js";
import { getFinanceSummary } from "../../../lib/ops/finance.js";
import type { OpContext } from "../../../lib/ops/context.js";
import { HOUSEHOLD, ledgerPeople } from "../../../lib/finance/ledger.js";
import { moneyBrief, moneyBriefLines, moneySection, needsAttention, type MoneyBrief, type MoneyBriefOptions, type SummaryLike } from "../../../lib/finance/money-brief.js";
import { moneyOptions, parseReminderOptions, sectionOn, type ReminderOptions } from "../../../lib/reminder-options.js";

const PUSH_KIND = "daily_summary";
const MONEY_PUSH_KIND = "finance_alert";
const APP_URL = process.env.APP_URL ?? "https://home.cristinegennaro.com";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const anthropic = new Anthropic();
const MODEL_ID = "claude-haiku-4-5-20251001";

// Household timezone — the schedule fires at 12:00 UTC, which is 6am CST
// (winter) / 7am CDT (summer). We format dates in this TZ for the summary.
const TZ = "America/Chicago";

// ── Date helpers ─────────────────────────────────────────────────────────────

function isoDate(d: Date): string {
  // YYYY-MM-DD in the household timezone
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")!.value;
  const m = parts.find((p) => p.type === "month")!.value;
  const day = parts.find((p) => p.type === "day")!.value;
  return `${y}-${m}-${day}`;
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone: TZ,
    hour: "numeric",
    minute: "2-digit",
  });
}

// ── Data gathering ───────────────────────────────────────────────────────────

interface SummaryData {
  today: string;
  todayTasks: { title: string; assignedTo: string[]; overdueDays: number }[];
  todayEvents: { title: string; startLabel: string; isAllDay: boolean; assignedTo: string[] }[];
  todayDayStatuses: { person: string; status: string; notes: string | null }[];
  upcomingTrips: { name: string; type: string | null; startDate: string; endDate: string; daysAway: number; participants: string[] }[];
  upcomingAllDayEvents: { title: string; date: string; daysAway: number; assignedTo: string[] }[];
  upcomingMultiPersonEvents: { title: string; date: string; daysAway: number; assignedTo: string[] }[];
  // Home Assistant state snapshot. `available` = false when HA didn't respond
  // to the healthcheck — the summary then renders a "devices unreachable"
  // note instead of the home-status line.
  home: {
    available: boolean;
    devices: { friendlyName: string; domain: string; summary: string }[];
  };
  // Aviation weather briefing for the household's default airport.
  // Mode switches to "aviation" when someone is flying in the next 2
  // days (either a PERSONAL_FLIGHT trip leg or a flight-ish calendar
  // event). Haiku renders the plain or aviation flavor accordingly.
  weather: {
    available: boolean;
    icao: string;
    mode: "plain" | "aviation";
    metar: ParsedMetar | null;
    taf: ParsedTaf | null;
    flyingContext: FlyingDetection;
  };
  // Active reminders with a scheduled fire in today (local day). Gives
  // the household a heads-up on everything queued for the day ahead —
  // medications, supplements, chores, etc.
  todayReminders: {
    name: string;
    kind: string | null;
    target: string; // "Group" or person name
    nextFireLabel: string; // localized HH:MM
    items: { name: string; notes?: string }[];
  }[];
  // Active pregnancies with gestational age and the care-timeline items
  // that need attention (overdue, window open now, or opening within a
  // week). `newWeek` = today is the first day of a new gestational week.
  pregnancies: {
    person: string;
    gestationalAge: string;
    weeks: number;
    newWeek: boolean;
    trimester: number;
    daysToGo: number;
    careItems: { title: string; urgency: "OVERDUE" | "DUE_NOW" | "SOON"; windowStart: string; windowEnd: string }[];
  }[];
}

async function gatherData(options: ReminderOptions = {}): Promise<SummaryData> {
  const now = new Date();
  const todayStr = isoDate(now);
  const day1Str = isoDate(addDays(now, 1));
  const day2Str = isoDate(addDays(now, 2));
  const day3Str = isoDate(addDays(now, 3));
  const upcomingDates = new Set([day1Str, day2Str, day3Str]);

  // People — used to render names
  const { data: people } = await client.models.homePerson.list();
  const peopleById = new Map((people ?? []).map((p) => [p.id, p]));
  const nameOf = (ids: (string | null | undefined)[] | null | undefined): string[] =>
    (ids ?? [])
      .filter((id): id is string => !!id)
      .map((id) => peopleById.get(id)?.name ?? "?")
      .filter(Boolean);

  // ── Today's tasks: open tasks due today or earlier ──
  const { data: allTasks } = await client.models.homeTask.list({
    filter: { isCompleted: { eq: false } },
    limit: 500,
  });
  const todayTasks = (allTasks ?? [])
    .filter((t) => {
      if (!t.dueDate) return false;
      const due = isoDate(new Date(t.dueDate));
      return due <= todayStr;
    })
    .map((t) => {
      const dueDay = new Date(t.dueDate!);
      const msPerDay = 24 * 60 * 60 * 1000;
      const overdueDays = Math.max(
        0,
        Math.floor((new Date(todayStr).getTime() - new Date(isoDate(dueDay)).getTime()) / msPerDay)
      );
      return {
        title: t.title,
        assignedTo: nameOf(t.assignedPersonIds),
        overdueDays,
      };
    });

  // ── Today's events: startAt within today ──
  // Query a wider window then filter by TZ-local date string
  // Every page (one page stops short once feeds add hundreds of events),
  // then only feeds meant for the summary, owners filled in from the feed.
  const [eventRows, feedRows] = await Promise.all([
    listAllPages<Schema["homeCalendarEvent"]["type"]>(client.models.homeCalendarEvent, { limit: 1000 }),
    listAllPages<FeedSettings>(client.models.homeCalendarFeed),
  ]);
  const allEvents = eventsFor(eventRows, feedRows, "SUMMARY");
  const todayEvents = allEvents
    .filter((e) => isoDate(new Date(e.startAt)) === todayStr)
    .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime())
    .map((e) => ({
      title: e.title,
      startLabel: e.isAllDay ? "All day" : formatTime(e.startAt),
      isAllDay: !!e.isAllDay,
      assignedTo: nameOf(e.assignedPersonIds),
    }));

  // ── Today's day statuses per person ──
  const { data: todayDays } = await client.models.homeCalendarDay.list({
    filter: { date: { eq: todayStr } },
  });
  const todayDayStatuses = (todayDays ?? [])
    .map((d) => {
      const person = peopleById.get(d.personId)?.name ?? "?";
      return { person, status: d.status ?? "", notes: d.notes ?? null };
    })
    .filter((d) => d.status);

  // ── Upcoming trips: starting within the next 3 days ──
  const { data: allTrips } = await client.models.homeTrip.list({ limit: 200 });
  const upcomingTrips = (allTrips ?? [])
    .filter((t) => upcomingDates.has(t.startDate) || t.startDate === todayStr)
    .map((t) => {
      const msPerDay = 24 * 60 * 60 * 1000;
      const daysAway = Math.round(
        (new Date(t.startDate).getTime() - new Date(todayStr).getTime()) / msPerDay
      );
      return {
        name: t.name,
        type: t.type ?? null,
        startDate: t.startDate,
        endDate: t.endDate,
        daysAway,
        participants: nameOf(t.participantIds),
      };
    })
    .sort((a, b) => a.daysAway - b.daysAway);

  // ── Upcoming all-day + multi-person events within the next 3 days ──
  const upcomingEvents = (allEvents ?? [])
    .filter((e) => {
      const d = isoDate(new Date(e.startAt));
      return upcomingDates.has(d);
    })
    .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());

  const msPerDay = 24 * 60 * 60 * 1000;
  const upcomingAllDayEvents = upcomingEvents
    .filter((e) => !!e.isAllDay)
    .map((e) => {
      const d = isoDate(new Date(e.startAt));
      return {
        title: e.title,
        date: d,
        daysAway: Math.round((new Date(d).getTime() - new Date(todayStr).getTime()) / msPerDay),
        assignedTo: nameOf(e.assignedPersonIds),
      };
    });

  // Multi-person = explicitly assigned to 2+ people OR household (empty list)
  const upcomingMultiPersonEvents = upcomingEvents
    .filter((e) => {
      const assigned = (e.assignedPersonIds ?? []).filter((id): id is string => !!id);
      return assigned.length === 0 || assigned.length >= 2;
    })
    .filter((e) => !e.isAllDay) // don't double-list with all-day events
    .map((e) => {
      const d = isoDate(new Date(e.startAt));
      return {
        title: e.title,
        date: d,
        daysAway: Math.round((new Date(d).getTime() - new Date(todayStr).getTime()) / msPerDay),
        assignedTo: nameOf(e.assignedPersonIds),
      };
    });

  // Sections the reminder's options leave out are empty, so the model omits
  // them (home "available" with no devices = no Home section, no warning).
  const on = (s: Parameters<typeof sectionOn>[1]) => sectionOn(options, s);
  return {
    today: todayStr,
    todayTasks: on("today") ? todayTasks : [],
    todayEvents: on("today") ? todayEvents : [],
    todayDayStatuses: on("today") ? todayDayStatuses : [],
    upcomingTrips: on("comingUp") ? upcomingTrips : [],
    upcomingAllDayEvents: on("comingUp") ? upcomingAllDayEvents : [],
    upcomingMultiPersonEvents: on("comingUp") ? upcomingMultiPersonEvents : [],
    home: on("home") ? await gatherHomeState() : { available: true, devices: [] },
    weather: on("weather")
      ? await gatherWeatherBriefing(allEvents ?? [])
      : { available: false, icao: "", mode: "plain", metar: null, taf: null, flyingContext: { flying: false } },
    todayReminders: on("reminders") ? await gatherTodayReminders(people ?? [], todayStr) : [],
    pregnancies: on("baby") ? await gatherPregnancies(people ?? [], todayStr) : [],
  };
}

// ── Pregnancy ────────────────────────────────────────────────────────────────

async function gatherPregnancies(
  people: PersonLite[],
  todayStr: string,
): Promise<SummaryData["pregnancies"]> {
  const { data: pregnancies } = await client.models.homePregnancy.list({
    filter: { status: { eq: "ACTIVE" } },
  });
  const out: SummaryData["pregnancies"] = [];
  for (const p of pregnancies ?? []) {
    const ga = gestationalAge(p.dueDate, todayStr);
    const { data: items } = await client.models.homeCareItem.list({
      filter: { pregnancyId: { eq: p.id } },
      limit: 500,
    });
    const careItems = (items ?? [])
      .map((i) => ({
        title: i.title,
        windowStart: i.windowStart,
        windowEnd: i.windowEnd,
        urgency: careUrgency(
          { status: i.status, windowStart: i.windowStart, windowEnd: i.windowEnd, scheduledAt: i.scheduledAt },
          todayStr,
          7,
        ),
      }))
      .filter((i): i is typeof i & { urgency: "OVERDUE" | "DUE_NOW" | "SOON" } =>
        i.urgency === "OVERDUE" || i.urgency === "DUE_NOW" || i.urgency === "SOON",
      )
      .sort((a, b) => a.windowStart.localeCompare(b.windowStart));
    out.push({
      person: people.find((x) => x.id === p.personId)?.name ?? "?",
      gestationalAge: ga.label,
      weeks: ga.weeks,
      newWeek: ga.dayOfWeek === 0,
      trimester: ga.trimester,
      daysToGo: ga.daysToGo,
      careItems,
    });
  }
  return out;
}

// ── Today's reminders ────────────────────────────────────────────────────────
// Gives the morning summary a heads-up on everything scheduled to fire
// today — lets the household see their medication/supplement schedule and
// any ad-hoc reminders queued up for the day without having to open the app.

interface PersonLite {
  id: string;
  name: string;
  defaultTimezone?: string | null;
}

async function gatherTodayReminders(
  people: PersonLite[],
  todayStr: string
): Promise<SummaryData["todayReminders"]> {
  try {
    const { data: reminders } = await client.models.homeReminder.list({
      filter: { status: { eq: "PENDING" } },
      limit: 200,
    });
    // Resolve TZs up front. For person-targeted reminders, use that
    // person's defaultTimezone; otherwise household TZ.
    const householdTz = await getHouseholdTimezone(client);
    const peopleTzById = new Map(
      people.map((p) => [p.id, { name: p.name, tz: p.defaultTimezone ?? null }])
    );
    const peopleById = new Map(people.map((p) => [p.id, p.name]));
    const results: SummaryData["todayReminders"] = [];

    for (const r of reminders ?? []) {
      // Time-based ones only (lib/reminders.ts); the summary itself is a reminder.
      if (r.relativeTo || r.contentKind === "MORNING_SUMMARY") continue;
      const targetPerson = r.personId ? peopleTzById.get(r.personId) : null;
      const tz = resolveReminderTimezone({
        targetKind: r.targetKind,
        targetPersonTz: targetPerson?.tz ?? null,
        householdTz,
      });
      const now = new Date();
      const next = r.rrule ? nextTimedFire(r, now, tz) : r.scheduledAt && !r.lastFiredAt && new Date(r.scheduledAt) > now ? new Date(r.scheduledAt) : null;
      if (!next || isoDate(next) !== todayStr) continue;
      const earliestToday = next;

      const target =
        r.targetKind === "PERSON"
          ? peopleById.get(r.personId ?? "") ?? "?"
          : "Group";
      const nextFireLabel = earliestToday.toLocaleTimeString("en-US", {
        timeZone: TZ,
        hour: "numeric",
        minute: "2-digit",
      });

      results.push({
        name: r.name,
        kind: r.kind ?? null,
        target,
        nextFireLabel,
        items: r.message ? [{ name: r.message }] : [],
      });
    }

    // Sort by earliest fire time (already string-matched to today, so this
    // sorts by nextFireLabel which is HH:MM-ish. Simple is fine.)
    results.sort((a, b) => a.nextFireLabel.localeCompare(b.nextFireLabel));
    return results;
  } catch (err) {
    console.warn("Failed to load today's reminders:", err);
    return [];
  }
}

// ── Weather ──────────────────────────────────────────────────────────────────
// Fetches METAR + TAF for the household's default airport and decides
// plain vs aviation mode based on flight signals (trip legs + calendar).

async function gatherWeatherBriefing(
  allEvents: {
    title?: string | null;
    description?: string | null;
    startAt?: string | null;
  }[]
): Promise<SummaryData["weather"]> {
  try {
    // Fetch all trip legs — briefing filters to PERSONAL_FLIGHT in the
    // lookahead window itself. Cap at 500; we never have more than a
    // handful in flight at once.
    const { data: legs } = await client.models.homeTripLeg.list({ limit: 500 });

    const briefing = await getMorningWeatherBriefing(DEFAULT_ICAO, {
      tripLegs: (legs ?? []).map((l) => ({
        mode: l.mode,
        departAt: l.departAt,
      })),
      events: allEvents.map((e) => ({
        title: e.title,
        description: e.description,
        startAt: e.startAt,
      })),
      lookaheadDays: 2,
    });

    return {
      available: briefing.metar !== null || briefing.taf !== null,
      icao: briefing.icao,
      mode: briefing.mode,
      metar: briefing.metar,
      taf: briefing.taf,
      flyingContext: briefing.flyingContext,
    };
  } catch (err) {
    console.warn("Weather briefing failed:", err);
    return {
      available: false,
      icao: DEFAULT_ICAO,
      mode: "plain",
      metar: null,
      taf: null,
      flyingContext: { flying: false },
    };
  }
}

// ── Home Assistant state ─────────────────────────────────────────────────────
// Reads pinned devices from the cache (populated by hass-sync 10 min before
// this lambda runs) and formats a short summary per device. We don't call HA
// directly from here — the cache is always fresh enough, and if HA was down
// the hass-sync scheduled run will have left stale data which is still a
// reasonable "as of last sync" snapshot.
//
// The one live call we do make is a healthcheck — so we can tell the model
// "HA is unreachable right now" vs "here's the last known state".

async function gatherHomeState(): Promise<SummaryData["home"]> {
  let available = false;
  try {
    const baseUrl = process.env.HASS_BASE_URL;
    const token = process.env.HASS_TOKEN;
    if (baseUrl && token) {
      const hass = new HassClient(baseUrl, token);
      available = await hass.healthcheck();
    }
  } catch {
    available = false;
  }

  // Read pinned devices from the cache regardless — even if HA is down
  // right now, the cached state is still useful context.
  let devices: { friendlyName: string; domain: string; summary: string }[] = [];
  try {
    const { data: pinned } = await client.models.homeDevice.list({
      filter: { isPinned: { eq: true } },
      limit: 100,
    });
    devices = (pinned ?? [])
      .map((d) => ({
        friendlyName: d.friendlyName ?? d.entityId,
        domain: d.domain ?? "unknown",
        summary: summarizeDeviceState(d.domain ?? "", parseLastState(d.lastState)),
      }))
      .filter((d) => d.summary !== "");
  } catch (err) {
    console.warn("Failed to read pinned devices from cache:", err);
  }

  return { available, devices };
}

/**
 * homeDevice.lastState is stored as a JSON string (hass-sync writes
 * it that way to satisfy AppSync's AWSJSON scalar input validation).
 * This helper unwraps either a string OR an already-parsed object
 * for backward compatibility with any pre-existing rows.
 */
function parseLastState(
  raw: unknown
): { state?: string; attributes?: Record<string, any> } | null {
  if (raw == null) return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof raw === "object") {
    return raw as { state?: string; attributes?: Record<string, any> };
  }
  return null;
}

/**
 * Condense an HA state blob into a short human-readable string.
 *
 * Design principle: **only mention things worth mentioning.** A morning
 * briefing that lists every pinned device every day becomes noise.
 * Rules by domain:
 *
 *   climate      — always show indoor temp + mode (useful context)
 *   lock         — show only if UNLOCKED (actionable alert)
 *   cover        — show only if not closed (garage open → alert)
 *   vacuum       — show only if actively cleaning or in an error state
 *   appliances   — show only if running (forgot the laundry)
 *   battery      — any device at <20% appends "⚠️ low battery" to its line
 *
 * Returns "" to drop the device from the summary entirely.
 */
function summarizeDeviceState(
  domain: string,
  state: { state?: string; attributes?: Record<string, any> } | null
): string {
  if (!state) return "";
  const attrs = state.attributes ?? {};
  const s = state.state ?? "";

  // Low-battery suffix — applies to any domain. HA exposes this as
  // attributes.battery_level on devices that report it (locks, some
  // cameras, sensors). 20% cutoff is generous but not alarmist.
  const batteryLevel = attrs.battery_level;
  const lowBattery =
    typeof batteryLevel === "number" && batteryLevel < 20
      ? ` ⚠️ low battery (${batteryLevel}%)`
      : "";

  switch (domain) {
    case "climate": {
      // Always mentioned — glanceable context for "is the HVAC sane".
      const current = attrs.current_temperature;
      const target = attrs.temperature;
      const unit = attrs.temperature_unit ?? "°F";
      const parts: string[] = [];
      if (typeof current === "number") parts.push(`${Math.round(current)}${unit}`);
      if (typeof target === "number" && target !== current)
        parts.push(`→ ${Math.round(target)}${unit}`);
      if (s && s !== "off" && s !== "unavailable") parts.push(s);
      return parts.length > 0 ? parts.join(" ") + lowBattery : lowBattery.trim();
    }

    case "lock":
      // Only alert on unlocked state. "locked" is the desired state
      // and doesn't need a daily line. Unknown / unavailable filtered
      // out (usually means the radio missed the last poll).
      if (s === "unlocked") return "UNLOCKED" + lowBattery;
      return lowBattery.trim();

    case "cover":
      // Garage doors, gates. "closed" is desired; everything else
      // (open, opening, closing) gets a line.
      if (s === "closed" || s === "unavailable" || s === "") return lowBattery.trim();
      return (s === "open" ? "OPEN" : s) + lowBattery;

    case "vacuum":
      // Only when actively doing something or stuck.
      if (s === "cleaning" || s === "returning") return s + lowBattery;
      if (s === "error") return "⚠️ error" + lowBattery;
      return lowBattery.trim();

    default: {
      // Generic appliance heuristic for media_player, washer, dryer,
      // etc. Only surface when the state indicates active use.
      const activeStates = new Set([
        "on",
        "running",
        "playing",
        "washing",
        "drying",
        "in_progress",
      ]);
      if (activeStates.has(s)) return s + lowBattery;
      return lowBattery.trim();
    }
  }
}

// ── Composition ──────────────────────────────────────────────────────────────

function isEmpty(data: SummaryData): boolean {
  // Home device state alone isn't enough to justify a summary — if there's
  // nothing going on otherwise, we still send the friendly "all clear" and
  // skip the Anthropic call entirely. HA unavailability is noted in the
  // "all clear" version below when relevant.
  return (
    data.todayTasks.length === 0 &&
    data.todayEvents.length === 0 &&
    data.todayDayStatuses.length === 0 &&
    data.upcomingTrips.length === 0 &&
    data.upcomingAllDayEvents.length === 0 &&
    data.upcomingMultiPersonEvents.length === 0 &&
    data.pregnancies.length === 0
  );
}

interface ComposedSummary {
  whatsappText: string;
  pushTitle: string;
  pushBody: string;
}

async function composeSummary(data: SummaryData): Promise<ComposedSummary> {
  if (isEmpty(data)) {
    const dateLabel = new Date(data.today).toLocaleDateString("en-US", {
      timeZone: TZ,
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    return {
      whatsappText: `*Good morning!* ${dateLabel}\n\nAll clear today — nothing big coming up in the next few days. 🌤️`,
      pushTitle: `Good morning · ${dateLabel}`,
      pushBody: "All clear today — nothing big coming up.",
    };
  }

  const prompt = `You are formatting a concise daily household summary. You produce two outputs at once:
  1. A WhatsApp group-chat message (warm, multi-section, plain text).
  2. A short mobile push notification (one title + one body line) summarizing the same data.

Today: ${data.today}

Structured data (JSON):
${JSON.stringify(data, null, 2)}

WhatsApp output rules (key "whatsappText"):
- Start with a short greeting line with the day of week and date (e.g. "*Good morning! Thursday, April 9*").
- Use WhatsApp-flavored markdown: *bold* for headers, no other formatting.
- Group into up to these sections: "*Baby*", "*Today*", "*Coming up*", "*Home*", "*Weather*", "*Reminders*". Omit any section entirely if it has no content.
- Under "*Baby*" (first section, right after the greeting), render data.pregnancies if non-empty. First line: "🤰 <gestationalAge> · <daysToGo> days to go" (e.g. "🤰 7w4d · 229 days to go"). If newWeek is true, make it celebratory: "🎉 Week <weeks> starts today · <daysToGo> days to go". Then one "• " line per careItems entry: OVERDUE → "⚠️ <title> — window closed <windowEnd>"; DUE_NOW → "<title> — due by <windowEnd>"; SOON → "<title> — window opens <windowStart>". Write dates like "Oct 29". Don't add baby-development facts or advice that isn't in the data.
- Under "*Today*", list tasks, events, and any notable day statuses (WFH, PTO, travel) as short bullet lines starting with "• ".
- Under "*Coming up*", only show trips, all-day events, and multi-person events within the next 3 days. Include how many days away (e.g. "in 2 days").
- Under "*Home*", render whatever is in data.home.devices as compact lines. The data is pre-filtered: devices only appear if they're notable (unlocked doors, open garage, running washer, low battery, current indoor temperature). Keep it short — a single line per device or merge into a summary line like "🏠 Inside 68°F heat, all else normal". If data.home.devices is empty but home.available is true, omit the Home section entirely. Drop the section if home.available is false — instead add a single line "⚠️ Home devices unreachable — can't read device state" under the greeting.
- Under "*Weather*", render data.weather if available. Two modes:
  - If data.weather.mode is "plain": one line with the temp, wind (if notable), conditions, and flight rules. Format like "☀️ 82°F, winds 160@12, VFR". Use the parsed metar fields — don't paste the raw METAR string. Include a brief TAF summary ("clear through afternoon, TSRA expected after 6pm") if the taf has meaningful periods, otherwise just the METAR line.
  - If data.weather.mode is "aviation": the user is flying today or soon, so be more thorough. Include the raw METAR line, raw TAF, a decoded summary of significant weather in the TAF periods, and a one-line "flight conditions" verdict (VFR/MVFR/IFR). Mention the flyingContext.title so they know WHY it's in aviation mode ("For your flight on 4/12..."). Still keep it under ~150 words total.
  - If data.weather.available is false, omit the section entirely.
- Under "*Reminders*", render data.todayReminders if non-empty. One line per reminder: include the target (👥 for group, 👤 + name for person), the time it fires, the reminder name, and item names (especially useful for medications/supplements). Example: "💊 8am — Daily supplements: Vitamin B12, Omega-3". If more than 4 reminders today, render the 4 earliest and add "…and N more" on a final line. Omit the section entirely if data.todayReminders is empty.
- For tasks that are overdue, prefix with "⚠️".
- Keep it concise — no filler, no preamble about being an assistant. Don't add anything not in the data.
- Total length under 300 words.
- Plain text only.

Push notification rules (keys "pushTitle", "pushBody"):
- pushTitle: a short greeting with day-of-week and date, ≤45 characters. Example: "Good morning · Thu May 21".
- pushBody: ONE LINE summarizing the most important items, ≤140 characters. Lead with what the user most needs to know:
  - If there are overdue tasks, mention the count first.
  - If data.pregnancies is non-empty, include the gestational age compactly (e.g. "7w4d").
  - Then the rest: "N tasks · M events" today, plus one upcoming highlight (trip or notable event in next 3 days), plus any active home alert (unlocked door, open garage).
  - Use "·" as a separator. Skip anything irrelevant.
  - Example: "⚠️ 1 overdue · 3 tasks · 2 events · Trip to Chicago in 2 days"
  - Example: "2 events today · Mom visiting Sunday · 🏠 Front door unlocked"
- No emojis except: ⚠️ (overdue or alert), 🏠 (home alert). Keep punctuation simple.

Return ONLY a single JSON object with exactly these keys: whatsappText, pushTitle, pushBody. No code fences, no preamble.`;

  const response = await anthropic.messages.create({
    model: MODEL_ID,
    max_tokens: 1200,
    messages: [{ role: "user", content: prompt }],
  });

  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();

  return parseComposed(text, data);
}

// Pull the JSON object out of Haiku's response. Tolerates stray code
// fences or leading text from the model, and falls back to a deterministic
// push body keyed off the structured data if parsing fails.
function parseComposed(raw: string, data: SummaryData): ComposedSummary {
  const fallbackDateLabel = new Date(data.today).toLocaleDateString("en-US", {
    timeZone: TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const deterministicPushBody = buildFallbackPushBody(data);
  const fallback: ComposedSummary = {
    whatsappText: raw || "Daily summary unavailable.",
    pushTitle: `Good morning · ${fallbackDateLabel}`,
    pushBody: deterministicPushBody,
  };

  // Strip code fences if Haiku ignored the instruction.
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : raw).trim();
  const firstBrace = body.indexOf("{");
  const lastBrace = body.lastIndexOf("}");
  if (firstBrace < 0 || lastBrace <= firstBrace) return fallback;
  try {
    const parsed = JSON.parse(body.slice(firstBrace, lastBrace + 1));
    const whatsappText = typeof parsed.whatsappText === "string" ? parsed.whatsappText.trim() : "";
    const pushTitle = typeof parsed.pushTitle === "string" ? parsed.pushTitle.trim() : "";
    const pushBody = typeof parsed.pushBody === "string" ? parsed.pushBody.trim() : "";
    return {
      whatsappText: whatsappText || fallback.whatsappText,
      pushTitle: pushTitle || fallback.pushTitle,
      pushBody: pushBody || fallback.pushBody,
    };
  } catch {
    return fallback;
  }
}

function buildFallbackPushBody(data: SummaryData): string {
  const overdue = data.todayTasks.filter((t) => t.overdueDays > 0).length;
  const parts: string[] = [];
  if (overdue > 0) parts.push(`⚠️ ${overdue} overdue`);
  if (data.todayTasks.length > 0) parts.push(`${data.todayTasks.length} tasks`);
  if (data.todayEvents.length > 0) parts.push(`${data.todayEvents.length} events`);
  for (const p of data.pregnancies) parts.push(p.gestationalAge);
  const nextTrip = data.upcomingTrips[0];
  if (nextTrip) {
    parts.push(`${nextTrip.name} in ${nextTrip.daysAway}d`);
  }
  if (parts.length === 0) return "Nothing scheduled today.";
  return parts.join(" · ");
}

// ── Main handler ─────────────────────────────────────────────────────────────

export const handler: Handler = async (event?: { compose?: boolean; personalMoney?: boolean; options?: unknown }) => {
  console.log("Daily summary — gathering data");
  // The morning-summary reminder's options (lib/reminder-options.ts).
  const options = parseReminderOptions(event?.options);
  const money = moneyOptions(options);
  const data = await gatherData(options);
  console.log("Daily summary data:", JSON.stringify(data));

  const composed = await composeSummary(data);
  // Money: the household's (joint accounts, household budget) goes in the
  // group message, written here rather than by the model so the figures are
  // exactly the app's; each person's own goes to them alone (sendPersonalMoney).
  const household = money.household ? await financeBrief(HOUSEHOLD, data.today, money) : null;
  const section = household ? moneySection(household, data.today) : null;
  if (section) composed.whatsappText = `${composed.whatsappText.trim()}\n\n${section}`;
  if (household && needsAttention(household) && composed.pushBody.length < 120) composed.pushBody = `${composed.pushBody} · ⚠️ Money`;
  console.log("Daily summary composed:", composed);
  if (event?.personalMoney !== false && money.personal) await sendPersonalMoney(data.today, money);
  // The morning-summary reminder (reminder sweep) only wants the text: it
  // delivers on the reminder's own channels.
  if (event?.compose) return composed;

  const { data: created, errors } = await client.models.homeOutboundMessage.create({
    channel: "WHATSAPP",
    target: "GROUP",
    text: composed.whatsappText,
    status: "PENDING",
    kind: "daily_summary",
  });

  if (errors?.length) {
    console.error("Failed to create outbound message:", errors);
    throw new Error(errors[0].message);
  }

  console.log("Outbound message queued:", created?.id);

  // Fan out the short push to every household member who hasn't muted
  // this kind. Push failure is non-fatal — the WA path still delivers.
  const pushResult = await fanOutPush(composed.pushTitle, composed.pushBody);

  return {
    messageId: created?.id,
    length: composed.whatsappText.length,
    pushSent: pushResult.sent,
    pushErrors: pushResult.errors,
  };
};

// ── Money ────────────────────────────────────────────────────────────────────

// get_finance_summary run in-process: the Lambda can read every model.
const opCtx: OpContext = {
  client,
  storage: {
    storeFromUrl: async () => {
      throw new Error("no storage here");
    },
    copyUpload: async () => {
      throw new Error("no storage here");
    },
  },
  actor: { via: "api" },
};

async function financeBrief(ledger: string, today: string, opts: MoneyBriefOptions): Promise<MoneyBrief | null> {
  try {
    const out = await getFinanceSummary.run(opCtx, getFinanceSummary.input.parse({ ledger, cashFlowOwnOnly: true }));
    return moneyBrief(out as unknown as SummaryLike, today, opts);
  } catch (err) {
    console.warn(`Daily summary: money for ${ledger} failed:`, err);
    return null;
  }
}

/** Each adult's own accounts and budget, by push to them only, when something needs attention. */
async function sendPersonalMoney(today: string, opts: MoneyBriefOptions): Promise<void> {
  try {
    const people = await listAllPages<Schema["homePerson"]["type"]>(client.models.homePerson);
    const messages: ExpoPushMessage[] = [];
    for (const p of ledgerPeople(people as any[])) { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (p.active === false || p.notifyPush === false) continue;
      if ((p.mutedPushKinds ?? []).includes(MONEY_PUSH_KIND)) continue;
      const brief = await financeBrief(p.id, today, opts);
      if (!brief || !needsAttention(brief)) continue;
      const lines = moneyBriefLines(brief, today);
      let body = "";
      for (const l of lines) {
        const next = body ? `${body}\n${l}` : l;
        if (next.length > 220) break;
        body = next;
      }
      const { data: subs } = await client.models.homePushSubscription.list({ filter: { personId: { eq: p.id } } });
      for (const s of subs ?? []) {
        if (s.expoPushToken) messages.push({ to: s.expoPushToken, title: "Your money · heads-up", body: body || lines[0], data: { kind: MONEY_PUSH_KIND, url: `${APP_URL}/finance/cash-flow` } });
      }
    }
    if (!messages.length) return;
    const tickets = await sendExpoPush(messages);
    console.log(`Daily summary: personal money pushes ${tickets.filter((t) => t.status !== "error").length}/${tickets.length}`);
  } catch (err) {
    console.warn("Daily summary: personal money failed:", err);
  }
}

// ── Push fan-out ────────────────────────────────────────────────────────────
// Mirrors the reminder-sweep dispatch pattern: filter household members
// by notifyPush + per-kind mute, collect every Expo token, send a single
// batched POST to Expo's push API.

async function fanOutPush(title: string, body: string): Promise<{ sent: number; errors: number }> {
  try {
    const { data: people } = await client.models.homePerson.list();
    const household = (people ?? []).filter((p) => {
      if (p.active === false) return false;
      if (p.notifyPush === false) return false;
      const muted = (p.mutedPushKinds ?? []).filter((k): k is string => !!k);
      if (muted.includes(PUSH_KIND)) return false;
      return isHouseholdMember(p);
    });

    const tokenLists = await Promise.all(
      household.map(async (p) => {
        const { data } = await client.models.homePushSubscription.list({
          filter: { personId: { eq: p.id } },
        });
        return (data ?? []).map((s) => s.expoPushToken).filter((t): t is string => !!t);
      })
    );
    const tokens = Array.from(new Set(tokenLists.flat()));
    if (tokens.length === 0) {
      console.log("Daily summary push: no eligible recipients");
      return { sent: 0, errors: 0 };
    }

    const messages: ExpoPushMessage[] = tokens.map((token) => ({
      to: token,
      title,
      body,
      data: { kind: PUSH_KIND },
    }));
    const tickets = await sendExpoPush(messages);
    const errors = tickets.filter((t) => t.status === "error").length;
    console.log(`Daily summary push: ${tickets.length - errors}/${tickets.length} delivered`);
    return { sent: tickets.length - errors, errors };
  } catch (err) {
    console.warn("Daily summary push fan-out failed:", err);
    return { sent: 0, errors: 0 };
  }
}
