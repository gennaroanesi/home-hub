// Per-feed settings for imported calendars (homeCalendarFeed): who the
// feed's events belong to, and which features read them. Every reader of
// homeCalendarEvent goes through `eventsFor`, so a work calendar can show
// on the calendar without crowding the week planner, and its events land
// in the owner's row instead of asking "who is it for?".

export const FEED_USES = ["CALENDAR", "WEEK", "SUMMARY", "AGENT"] as const;
export type FeedUse = (typeof FEED_USES)[number];

export const FEED_USE_LABELS: Record<FeedUse, string> = {
  CALENDAR: "Calendar & home",
  WEEK: "Week planner",
  SUMMARY: "Daily summary",
  AGENT: "Janet",
};

/** ASK: assign each event by hand (the planner asks). HOUSEHOLD: everyone's. PEOPLE: ownerPersonIds'. */
export const FEED_OWNER_MODES = ["ASK", "HOUSEHOLD", "PEOPLE"] as const;
export type FeedOwnerMode = (typeof FEED_OWNER_MODES)[number];

export interface FeedSettings {
  id: string;
  ownerMode?: string | null;
  ownerPersonIds?: (string | null)[] | null;
  uses?: (string | null)[] | null;
}

export interface FeedEvent {
  feedId?: string | null;
  assignedPersonIds?: (string | null)[] | null;
}

/**
 * Two-way feeds (a CalDAV calendar, `caldavUrl`) take edits: the
 * calendar-push Lambda writes event changes back to the calendar, and
 * `writeNewEvents` sends events made in the app there too. Other feeds are
 * read-only, since the next sync would undo an edit.
 */
export interface TwoWayFeed {
  id: string;
  name?: string | null;
  caldavUrl?: string | null;
  writeNewEvents?: boolean | null;
  /** New app events for these people go here by default (the Baby calendar: the baby). */
  newEventPersonIds?: (string | null)[] | null;
  active?: boolean | null;
  /** Meetings renamed in the app (a read-only calendar's, by seriesKey): see isTwoWayFeed. */
  titleOverrides?: unknown;
}

/**
 * Whether the app writes to this calendar (CalDAV). A calendar with meetings
 * renamed in the app (titleOverrides: the work calendar) is never written
 * to, even with a CalDAV URL: those names stay in the app and must never
 * reach the calendar.
 */
export function isTwoWayFeed(feed: Pick<TwoWayFeed, "caldavUrl" | "titleOverrides"> | null | undefined): boolean {
  if (!feed?.caldavUrl?.trim()) return false;
  return Object.keys(titleOverridesOf(feed)).length === 0;
}

/**
 * Whether a feed can be linked to an iCloud calendar: its subscription is
 * one (webcal://…icloud.com, a published iCloud calendar). A Google or work
 * calendar can't be written back to; linking one by mistake would make its
 * sync read the iCloud calendar instead.
 */
export function canLinkToICloud(feed: { url?: string | null }): boolean {
  try {
    const host = new URL((feed.url ?? "").trim().replace(/^webcals?:\/\//i, "https://")).hostname.toLowerCase();
    return host === "icloud.com" || host.endsWith(".icloud.com");
  } catch {
    return false;
  }
}

/** Can the app edit (and delete) this event? Native events and two-way feeds' events, not other feeds'. */
export function eventEditable(event: { feedId?: string | null }, feeds: Array<Pick<TwoWayFeed, "id" | "caldavUrl" | "titleOverrides">>): boolean {
  if (!event.feedId) return true;
  return isTwoWayFeed(feeds.find((f) => f.id === event.feedId));
}

/** The calendar new app events go to, if any: the active two-way feed marked `writeNewEvents`. */
export function newEventsFeed<F extends TwoWayFeed>(feeds: F[]): F | null {
  return feeds.find((f) => f.active !== false && isTwoWayFeed(f) && f.writeNewEvents === true) ?? null;
}

/**
 * The calendar a new app event for these people goes to when none is picked:
 * the two-way calendar named for them (`newEventPersonIds`) when they all
 * share one, else the general one (`newEventsFeed`). A mix (the baby and a
 * parent), the household or nobody takes the general one. A person named on
 * two calendars takes the first by name, so the answer never depends on
 * load order.
 */
export function newEventsFeedFor<F extends TwoWayFeed>(personIds: (string | null)[] | null | undefined, feeds: F[]): F | null {
  const people = [...new Set((personIds ?? []).filter((x): x is string => !!x))];
  if (people.length) {
    const named = writableFeeds(feeds).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id));
    const feedOf = (p: string) => named.find((f) => (f.newEventPersonIds ?? []).includes(p)) ?? null;
    const first = feedOf(people[0]);
    if (first && people.every((p) => feedOf(p) === first)) return first;
  }
  return newEventsFeed(feeds);
}

/** `homeCalendarEvent.pushToFeedId` for "keep it in the app". */
export const APP_ONLY = "APP_ONLY";

/** The two-way calendars an event made in the app can be sent to. */
export function writableFeeds<F extends TwoWayFeed>(feeds: F[]): F[] {
  return feeds.filter((f) => f.active !== false && isTwoWayFeed(f));
}

/**
 * Where an event made in the app goes: the calendar picked on it
 * (`pushToFeedId`), none for APP_ONLY, else the default for the people it's
 * for (`newEventsFeedFor`). A picked calendar that's gone or no longer
 * two-way keeps it in the app.
 */
export function newEventTarget<F extends TwoWayFeed>(
  event: { pushToFeedId?: string | null; assignedPersonIds?: (string | null)[] | null },
  feeds: F[],
): F | null {
  const picked = event.pushToFeedId?.trim();
  if (!picked) return newEventsFeedFor(event.assignedPersonIds, feeds);
  if (picked === APP_ONLY) return null;
  return writableFeeds(feeds).find((f) => f.id === picked) ?? null;
}

/** A feed with no `uses` saved predates the setting and is used everywhere. */
export function feedUsedFor(feed: FeedSettings, use: FeedUse): boolean {
  const uses = (feed.uses ?? []).filter(Boolean);
  return uses.length === 0 ? true : uses.includes(use);
}

export function feedOwnerMode(feed: FeedSettings | undefined): FeedOwnerMode {
  const mode = feed?.ownerMode;
  if (mode === "HOUSEHOLD") return "HOUSEHOLD";
  if (mode === "PEOPLE" && (feed?.ownerPersonIds ?? []).some(Boolean)) return "PEOPLE";
  return "ASK";
}

/**
 * The events `use` should see: native events, plus events from feeds used
 * for it (events whose feed is gone are kept). An event nobody was assigned
 * to takes its feed's owners; `feedOwned` is true when the feed settles who
 * it's for, so nothing should ask.
 */
export function eventsFor<E extends FeedEvent>(events: E[], feeds: FeedSettings[], use: FeedUse): Array<E & { feedOwned: boolean }> {
  const byId = new Map(feeds.map((f) => [f.id, f]));
  const out: Array<E & { feedOwned: boolean }> = [];
  for (const e of events) {
    const feed = e.feedId ? byId.get(e.feedId) : undefined;
    if (feed && !feedUsedFor(feed, use)) continue;
    const own = (e.assignedPersonIds ?? []).filter((x): x is string => !!x);
    const mode = feedOwnerMode(feed);
    if (own.length || mode === "ASK") {
      out.push({ ...e, feedOwned: !!feed && mode !== "ASK" });
    } else {
      const owners = mode === "PEOPLE" ? (feed!.ownerPersonIds ?? []).filter((x): x is string => !!x) : [];
      out.push({ ...e, assignedPersonIds: owners, feedOwned: true });
    }
  }
  return out;
}

/** Feed rows that share an ICS UID; all but one are duplicates to delete. Keeps a hand-assigned row if there is one. */
export function duplicateFeedRows<E extends { id: string; externalUid?: string | null; assignedPersonIds?: (string | null)[] | null; createdAt?: string | null }>(
  rows: E[],
): { keep: Map<string, E>; extra: E[] } {
  const keep = new Map<string, E>();
  const extra: E[] = [];
  const score = (e: E) => ((e.assignedPersonIds ?? []).some(Boolean) ? 1 : 0);
  for (const e of rows) {
    if (!e.externalUid) continue;
    const cur = keep.get(e.externalUid);
    if (!cur) {
      keep.set(e.externalUid, e);
      continue;
    }
    const better = score(e) > score(cur) || (score(e) === score(cur) && (e.createdAt ?? "") < (cur.createdAt ?? ""));
    if (better) {
      extra.push(cur);
      keep.set(e.externalUid, e);
    } else {
      extra.push(e);
    }
  }
  return { keep, extra };
}

// ── The Calendar feeds screens (web pages/admin/calendar-feeds.tsx, phone more/calendar-feeds.tsx) ──

/** The owner picker's value: "ASK", "HOUSEHOLD", or a household member's id. */
export function feedOwnerValue(feed: FeedSettings): string {
  const mode = feedOwnerMode(feed);
  return mode === "PEOPLE" ? (feed.ownerPersonIds ?? []).find(Boolean)! : mode;
}

export function feedOwnerLabel(feed: FeedSettings, people: Array<{ id: string; name: string }>): string {
  const v = feedOwnerValue(feed);
  if (v === "ASK") return "Assign each event";
  if (v === "HOUSEHOLD") return "Household";
  return people.find((p) => p.id === v)?.name ?? "Someone";
}

/** Where a feed is used; none saved = everywhere. */
export function feedUsesOf(feed: Pick<FeedSettings, "uses"> | null | undefined): FeedUse[] {
  const saved = (feed?.uses ?? []).filter((u): u is FeedUse => (FEED_USES as readonly string[]).includes(u ?? ""));
  return saved.length ? saved : [...FEED_USES];
}

/** The owner picker's value → the fields saved on the feed. */
export function feedOwnerFields(owner: string): { ownerMode: FeedOwnerMode; ownerPersonIds: string[] } {
  return owner === "ASK" || owner === "HOUSEHOLD" ? { ownerMode: owner, ownerPersonIds: [] } : { ownerMode: "PEOPLE", ownerPersonIds: [owner] };
}

/** Feeds that must stop taking new app events when `feedId` starts to: one two-way feed at most does. */
export function otherWriteNewFeeds<F extends TwoWayFeed>(feeds: F[], feedId: string): F[] {
  return feeds.filter((f) => f.id !== feedId && f.writeNewEvents);
}

/** An iCloud calendar listed by /api/calendar/icloud. */
export type ICloudCalendar = { name: string; url: string; writable: boolean };

/** The calendar to preselect: the current link, else one named like the feed, else the only writable one. */
export function defaultICloudCalendar(calendars: ICloudCalendar[], feed: { name: string; caldavUrl?: string | null } | null): string {
  const writable = calendars.filter((c) => c.writable);
  const first = feed?.name.toLowerCase().split(" ")[0] ?? "";
  return (
    (writable.find((c) => c.url === feed?.caldavUrl) ??
      writable.find((c) => feed && c.name.toLowerCase().includes(first)) ??
      (writable.length === 1 ? writable[0] : null))?.url ?? ""
  );
}

/** Enough to ask iCloud: the saved login, or an Apple ID and an app-specific password (16 letters, shown as xxxx-xxxx-xxxx-xxxx). */
export function canListICloud(useSaved: boolean, appleId: string, password: string): boolean {
  return useSaved || (!!appleId.trim() && password.replace(/\s+/g, "").length >= 16);
}

type FeedSyncData = { feedCount?: number | null; created?: number | null; updated?: number | null; deleted?: number | null; errors?: (string | null)[] | null };

/** What a syncCalendarFeeds run did, as a title and one line. */
export function describeFeedSync(data: FeedSyncData | null | undefined, gqlErrors: string[] = []): { ok: boolean; title: string; detail: string } {
  const errs = [...gqlErrors, ...(data?.errors ?? []).filter((e): e is string => !!e)];
  if (errs.length) return { ok: false, title: "Sync finished with errors", detail: errs.join("; ").slice(0, 200) };
  return {
    ok: true,
    title: "Sync complete",
    detail: `${data?.feedCount ?? 0} feed(s); ${data?.created ?? 0} new, ${data?.updated ?? 0} updated, ${data?.deleted ?? 0} removed`,
  };
}

// ── Read-only feeds: renaming a meeting on our side ──────────────────────

/**
 * The meeting an imported event belongs to, for renames: its UID without
 * the occurrence the sync adds ("uid#2026-12-07T19:30:00.000Z") and without
 * the "_R20261130T193000" Google appends when a repeating meeting is split,
 * so a rename keeps covering it after a reschedule.
 */
export function seriesKey(externalUid: string | null | undefined): string {
  const uid = (externalUid ?? "").split("#")[0];
  return uid.replace(/_R\d{8}T\d{6}(?=@|$)/, "");
}

/** A read-only feed's renames: seriesKey → the name shown here (`homeCalendarFeed.titleOverrides`). */
export function titleOverridesOf(feed: { titleOverrides?: unknown } | null | undefined): Record<string, string> {
  let raw = feed?.titleOverrides;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === "string" && v.trim()) out[k] = v.trim();
  return out;
}

/** The title an imported event shows: its meeting's rename, else the calendar's own. */
export function importedTitle(overrides: Record<string, string>, externalUid: string | null | undefined, feedTitle: string): string {
  return overrides[seriesKey(externalUid)] ?? feedTitle;
}
