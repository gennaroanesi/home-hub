// Reminders: one schedule and one message each (no items). Pure rules,
// shared by the reminder sweep, the ops (Janet, API, hh) and the pages.
//
// A reminder fires either
//   - on time: `scheduledAt` once, or repeating by `rrule` (household / the
//     person's local time, lib/reminder-schedule.ts) between startDate and
//     endDate; or
//   - before each trip / flight / hotel check-in (`relativeTo` +
//     `offsetMinutes`): one rule covers every upcoming one, and `firedFor`
//     remembers which it already sent for.
//
// Its message is
//   - `message`: fixed text ("Ibuprofen 600mg, with food"); and / or
//   - `blocks`: sections fed by read tools (lib/reminder-blocks.ts; before a
//     trip / flight / hotel their input can name it: {{tripId}}, {{legId}},
//     {{reservationId}}), written up by Janet following `prompt`, or sent as
//     they are when every section is exact text and there's no prompt;
//   - `prompt` alone: Janet writes it, looking things up with read-only tools.
// (`contentKind` built-ins are retired: RETIRED_CONTENT_KINDS.)
//
// It goes to a person or the household on `channels` (PUSH, WHATSAPP,
// EMAIL); none picked = the person's own defaults (notifyPush /
// notifyWhatsApp). Plain-message reminders for the same people and channels
// that come due in the same sweep go out as one message (`bundleKey`).

import { formatScheduleLabel, nextOccurrence } from "./reminder-schedule";
import { blockOn, parseBlocks } from "./reminder-blocks";

export const REMINDER_CHANNELS = ["PUSH", "WHATSAPP", "EMAIL"] as const;
export type ReminderChannel = (typeof REMINDER_CHANNELS)[number];
export const CHANNEL_LABELS: Record<ReminderChannel, string> = { PUSH: "Phone notification", WHATSAPP: "WhatsApp", EMAIL: "Email" };

export const RELATIVE_TO = ["TRIP", "FLIGHT", "HOTEL"] as const;
export type RelativeTo = (typeof RELATIVE_TO)[number];
export const RELATIVE_LABELS: Record<RelativeTo, string> = { TRIP: "each trip starts", FLIGHT: "each flight", HOTEL: "each hotel check-in" };

/**
 * Built-ins that became sections (blocks) + a prompt: the morning summary,
 * the week plan, and the trip checklist / flight / hotel messages (now the
 * read ops get_trip_checklist_status / get_flight_brief / get_hotel_brief).
 * A row still carrying one isn't sent until rewritten; new ones can't be set.
 */
export const RETIRED_CONTENT_KINDS = ["WEEK_PLAN", "MORNING_SUMMARY", "TRIP_CHECKLIST", "FLIGHT", "HOTEL"] as const;

export type ReminderLike = {
  id?: string;
  name: string;
  status?: string | null;
  scheduledAt?: string | null;
  rrule?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  lastFiredAt?: string | null;
  relativeTo?: string | null;
  offsetMinutes?: number | null;
  firedFor?: (string | null)[] | null;
  message?: string | null;
  contentKind?: string | null;
  link?: string | null;
  prompt?: string | null;
  /** Content blocks (lib/reminder-blocks.ts): stored JSON, or parsed by list_reminders. */
  blocks?: unknown;
  channels?: (string | null)[] | null;
  targetKind?: string | null;
  personId?: string | null;
};

/** Window around "now" a sweep treats as due: up to 15 minutes early, a few minutes late. */
export const EARLY_MS = 15 * 60_000;
export const LATE_MS = 5 * 60_000;
/** A relative reminder still goes out this late (a sweep missed, or the trip was added close to it). */
export const RELATIVE_LATE_MS = 6 * 3600_000;

/** An end date includes its whole day (a bare date would stop at its midnight UTC). */
function endOfDay(d: string | null | undefined): string | null {
  if (!d) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T23:59:59.999Z` : d;
}

/** The next time a time-based reminder fires after `after` (exclusive), or null when it's done. */
export function nextTimedFire(r: ReminderLike, after: Date, tz: string): Date | null {
  if (r.rrule?.trim()) {
    // Without BYSECOND, rrule takes the seconds from the search start: pin them to :00.
    const rrule = /BYSECOND=/i.test(r.rrule) ? r.rrule : `${r.rrule.trim()};BYSECOND=0`;
    return nextOccurrence({ id: r.id ?? "r", name: r.name, rrule, startDate: r.startDate ?? null, endDate: endOfDay(r.endDate) }, after, tz);
  }
  if (!r.scheduledAt) return null;
  const at = new Date(r.scheduledAt);
  if (r.lastFiredAt && new Date(r.lastFiredAt) >= at) return null;
  return at > after ? at : null;
}

/**
 * Is a time-based reminder due in this sweep? Returns the occurrence it
 * fires for (recorded as lastFiredAt), or null.
 */
export function timedDue(r: ReminderLike, now: Date, tz: string): Date | null {
  const windowStart = new Date(now.getTime() - LATE_MS);
  const windowEnd = new Date(now.getTime() + EARLY_MS);
  if (r.rrule?.trim()) {
    const last = r.lastFiredAt ? new Date(r.lastFiredAt) : null;
    const from = last && last > windowStart ? last : new Date(windowStart.getTime() - 1);
    const next = nextTimedFire(r, from, tz);
    return next && next >= windowStart && next <= windowEnd ? next : null;
  }
  if (!r.scheduledAt) return null;
  const at = new Date(r.scheduledAt);
  if (r.lastFiredAt && new Date(r.lastFiredAt) >= at) return null;
  // A one-time reminder that was missed still goes out (late beats never).
  return at <= windowEnd ? at : null;
}

/** Something a relative reminder fires for: a trip, a flight leg or a hotel reservation. */
export type ReminderTarget = { key: string; at: Date; label: string; tripId: string; participantIds?: string[] };

/**
 * The targets a relative reminder fires for in this sweep: their time minus
 * the offset has come (up to 15 minutes early), the event itself hasn't
 * started yet, and it wasn't already sent for them.
 */
export function relativeDue(r: ReminderLike, targets: ReminderTarget[], now: Date): ReminderTarget[] {
  const offset = Math.max(0, r.offsetMinutes ?? 0) * 60_000;
  const done = new Set((r.firedFor ?? []).filter((x): x is string => !!x));
  return targets.filter((t) => {
    if (done.has(t.key)) return false;
    const fireAt = t.at.getTime() - offset;
    return fireAt <= now.getTime() + EARLY_MS && fireAt >= now.getTime() - RELATIVE_LATE_MS && t.at.getTime() > now.getTime();
  });
}

/** The next time a relative reminder would fire, for display (null when nothing's coming). */
export function nextRelativeFire(r: ReminderLike, targets: ReminderTarget[], now: Date): Date | null {
  const offset = Math.max(0, r.offsetMinutes ?? 0) * 60_000;
  const done = new Set((r.firedFor ?? []).filter((x): x is string => !!x));
  let best: Date | null = null;
  for (const t of targets) {
    if (done.has(t.key) || t.at.getTime() <= now.getTime()) continue;
    const at = new Date(Math.max(now.getTime(), t.at.getTime() - offset));
    if (!best || at < best) best = at;
  }
  return best;
}

/** firedFor after sending for `keys`, keeping only keys of targets still ahead (the list stays short). */
export function nextFiredFor(previous: (string | null)[] | null | undefined, keys: string[], liveKeys: Set<string>): string[] {
  return [...new Set([...(previous ?? []).filter((x): x is string => !!x && liveKeys.has(x)), ...keys])];
}

/** The channels picked, or null for "the person's defaults". */
export function pickedChannels(r: ReminderLike): ReminderChannel[] | null {
  const ch = (r.channels ?? []).filter((c): c is ReminderChannel => !!c && (REMINDER_CHANNELS as readonly string[]).includes(c));
  return ch.length ? [...new Set(ch)] : null;
}

/** "2 days", "5 hours", "30 minutes": an offset in words. */
export function offsetLabel(minutes: number | null | undefined): string {
  const m = Math.max(0, minutes ?? 0);
  if (m && m % 1440 === 0) return `${m / 1440} day${m === 1440 ? "" : "s"}`;
  if (m && m % 60 === 0) return `${m / 60} hour${m === 60 ? "" : "s"}`;
  return `${m} minute${m === 1 ? "" : "s"}`;
}

/** A plain-message reminder (no built-in, sections or prompt): ones due together for the same people and channels are bundled. */
export function bundleKey(r: ReminderLike): string | null {
  if (r.prompt?.trim() || r.relativeTo || parseBlocks(r.blocks).some(blockOn)) return null;
  return [r.targetKind ?? "GROUP", r.personId ?? "", (pickedChannels(r) ?? ["default"]).sort().join("+")].join("|");
}

/** One message for several plain reminders due together. */
export function bundledText(parts: Array<{ name: string; message?: string | null }>): { title: string; text: string } {
  if (parts.length === 1) return { title: parts[0].name, text: parts[0].message?.trim() || parts[0].name };
  return { title: "Reminders", text: parts.map((p) => `• ${p.message?.trim() || p.name}`).join("\n") };
}

/** Why this reminder can't be saved, or null. */
export function reminderProblem(r: ReminderLike): string | null {
  if (!r.name?.trim()) return "A reminder needs a name";
  if (r.contentKind) return `The built-in ${r.contentKind} is now made of sections: drop contentKind and pass blocks (get_trip_checklist_status / get_flight_brief / get_hotel_brief before a trip / flight / hotel)`;
  const hasContent = !!(r.message?.trim() || r.prompt?.trim() || parseBlocks(r.blocks).some(blockOn));
  if (!hasContent) return "Say what it sends: a message, sections or a prompt for Janet";
  if (r.relativeTo) {
    if (!(RELATIVE_TO as readonly string[]).includes(r.relativeTo)) return `Unknown event ${r.relativeTo}`;
    if (r.rrule?.trim()) return "A reminder before each trip / flight / hotel has no repeat of its own";
  } else if (!r.rrule?.trim() && !r.scheduledAt) return "Say when: a time, a repeat, or before each trip / flight / hotel";
  if (r.startDate && r.endDate && r.endDate < r.startDate) return "The end date is before the start";
  return null;
}

/** "1 day before each flight", "daily @ 8:00am until Dec 12", "once, Thu, Dec 3, 9:00 AM": when it fires, in words. */
export function describeWhen(r: ReminderLike, tz: string): string {
  if (r.relativeTo) {
    const what = RELATIVE_LABELS[r.relativeTo as RelativeTo] ?? r.relativeTo;
    return r.offsetMinutes ? `${offsetLabel(r.offsetMinutes)} before ${what}` : `when ${what}`;
  }
  if (r.rrule?.trim()) {
    const label = formatScheduleLabel({ rrule: r.rrule });
    const from = r.startDate ? ` from ${r.startDate}` : "";
    return `${label}${from}${r.endDate ? ` until ${r.endDate}` : ""}`;
  }
  if (!r.scheduledAt) return "";
  const at = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(r.scheduledAt));
  return `once, ${at}`;
}

/** What it sends, in a line or two: the message, the sections, Janet's prompt. */
export function reminderSummary(r: ReminderLike): string {
  const blocks = parseBlocks(r.blocks).filter(blockOn);
  return [
    r.message?.trim() || null,
    r.contentKind && !blocks.length ? `Old built-in ${r.contentKind}: not sent until it's rebuilt with sections` : null,
    blocks.length ? `Sections: ${blocks.map((b) => b.title).join(", ")}` : null,
    r.prompt?.trim() ? `Janet: ${r.prompt.trim().length > 160 ? `${r.prompt.trim().slice(0, 160)}…` : r.prompt.trim()}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

// ── Where a notification opens ───────────────────────────────────────────

/** Common places a reminder's notification can open (the editors' picks; any web path works). */
export const LINK_PRESETS: { path: string; label: string }[] = [
  { path: "/", label: "Home" },
  { path: "/week", label: "Week" },
  { path: "/calendar", label: "Calendar" },
  { path: "/tasks", label: "Tasks" },
  { path: "/trips", label: "Trips" },
  { path: "/finance", label: "Finance" },
  { path: "/finance/budget", label: "Budget" },
  { path: "/finance/scheduled", label: "Scheduled payments" },
  { path: "/finance/cash-flow", label: "Cash flow" },
  { path: "/health", label: "Health" },
  { path: "/reminders", label: "Reminders" },
];

/** A link as typed → a web path ("/week"), or null when it isn't one of ours. */
export function normalizeReminderLink(raw: string | null | undefined, host = "home.cristinegennaro.com"): string | null {
  const v = raw?.trim();
  if (!v) return null;
  const m = /^https?:\/\/([^/?#]+)(.*)$/i.exec(v);
  if (m) return m[1].toLowerCase() === host ? m[2] || "/" : null;
  return v.startsWith("/") ? v : `/${v}`;
}

/**
 * The web path a reminder's notification opens: its own `link` (with
 * {{tripId}} filled in), else the trip it fires for, else what it belongs
 * to; null = just the app.
 */
export function reminderLink(
  r: Pick<ReminderLike, "link"> & { parentType?: string | null; parentId?: string | null },
  target?: { tripId: string } | null,
): string | null {
  const own = normalizeReminderLink(r.link);
  if (own) return target ? own.replace(/\{\{\s*tripId\s*\}\}/g, encodeURIComponent(target.tripId)) : own;
  if (target) return `/trips/${encodeURIComponent(target.tripId)}`;
  if (r.parentId && r.parentType === "TRIP") return `/trips/${encodeURIComponent(r.parentId)}`;
  if (r.parentId && r.parentType === "TASK") return `/tasks?task=${encodeURIComponent(r.parentId)}`;
  if (r.parentId && r.parentType === "EVENT") return `/calendar?event=${encodeURIComponent(r.parentId)}`;
  return null;
}
