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
  active?: boolean | null;
}

export function isTwoWayFeed(feed: Pick<TwoWayFeed, "caldavUrl"> | null | undefined): boolean {
  return !!feed?.caldavUrl?.trim();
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
export function eventEditable(event: { feedId?: string | null }, feeds: Array<Pick<TwoWayFeed, "id" | "caldavUrl">>): boolean {
  if (!event.feedId) return true;
  return isTwoWayFeed(feeds.find((f) => f.id === event.feedId));
}

/** The calendar new app events go to, if any: the active two-way feed marked `writeNewEvents`. */
export function newEventsFeed<F extends TwoWayFeed>(feeds: F[]): F | null {
  return feeds.find((f) => f.active !== false && isTwoWayFeed(f) && f.writeNewEvents === true) ?? null;
}

/** `homeCalendarEvent.pushToFeedId` for "keep it in the app". */
export const APP_ONLY = "APP_ONLY";

/** The two-way calendars an event made in the app can be sent to. */
export function writableFeeds<F extends TwoWayFeed>(feeds: F[]): F[] {
  return feeds.filter((f) => f.active !== false && isTwoWayFeed(f));
}

/**
 * Where an event made in the app goes: the calendar picked on it
 * (`pushToFeedId`), none for APP_ONLY, else the feed marked writeNewEvents.
 * A picked calendar that's gone or no longer two-way keeps it in the app.
 */
export function newEventTarget<F extends TwoWayFeed>(event: { pushToFeedId?: string | null }, feeds: F[]): F | null {
  const picked = event.pushToFeedId?.trim();
  if (!picked) return newEventsFeed(feeds);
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
