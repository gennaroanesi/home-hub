import type { Handler } from "aws-lambda";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/ics-sync";
import type { Schema } from "../../data/resource";
import { isTwoWayFeed } from "../../../lib/calendar-feeds.js";
import { pullCaldavFeed, pullIcsFeed, pushPendingNative } from "../../../lib/calendar-sync.js";
import { readCaldavCreds } from "../../../lib/caldav-secret.js";
import { calendarCtag, type CaldavCreds } from "../../../lib/caldav.js";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

type Feed = Schema["homeCalendarFeed"]["type"];

interface FeedResult {
  total: number;
  pushed?: number;
  created: number;
  updated: number;
  unchanged: number;
  deleted: number;
  duplicatesRemoved: number;
  skipped?: boolean;
}

function toHttps(url: string): string {
  // iCloud publishes calendars as webcal://; plain HTTPS fetch works the
  // same — just rewrite the scheme.
  if (url.startsWith("webcal://")) return "https://" + url.slice("webcal://".length);
  return url;
}

/** A read-only feed: fetch its file and mirror it (pullIcsFeed: one row per occurrence, renames kept). */
async function syncFeed(feed: Feed, full: boolean): Promise<FeedResult & { contentHash: string }> {
  const res = await fetch(toHttps(feed.url), { redirect: "follow" });
  if (!res.ok) throw new Error(`fetch ${res.status} ${res.statusText}`);
  return pullIcsFeed(client, feed, await res.text(), { force: full });
}

interface SyncSummary {
  feedCount: number;
  totalEvents: number;
  created: number;
  updated: number;
  deleted: number;
  errors: string[];
}

/**
 * Runs every minute. Most runs only ask each feed whether anything changed
 * (a read-only feed's file + renames against `contentHash`, a two-way
 * calendar's CalDAV ctag) and stop there. Every 15 minutes, or with
 * `{ full: true }`, every feed is read in full and app events the push
 * missed are re-sent, as a safety net.
 */
export const handler: Handler<{ full?: boolean } | undefined, SyncSummary> = async (event) => {
  const now = new Date();
  const full = event?.full === true || now.getUTCMinutes() % 15 === 0;
  const { data: feeds, errors } = await client.models.homeCalendarFeed.list({ limit: 1000 });
  if (errors?.length) {
    console.error("ics-sync: failed to list feeds", errors);
    throw new Error(errors[0].message);
  }
  const active = (feeds ?? []).filter((f) => f.active !== false);

  const aggregate: SyncSummary = {
    feedCount: active.length,
    totalEvents: 0,
    created: 0,
    updated: 0,
    deleted: 0,
    errors: [],
  };
  let skipped = 0;

  // Two-way feeds read the calendar over CalDAV with the account in
  // Secrets Manager; read-only feeds fetch their ICS URL.
  let creds: CaldavCreds | null = null;
  const getCreds = async () => (creds ??= await readCaldavCreds());

  for (const feed of active) {
    try {
      let result: FeedResult;
      const saved: Record<string, string | null> = {};
      if (isTwoWayFeed(feed)) {
        // The ctag is read before the pull, so a change made during it is
        // seen next time rather than missed.
        const ctag = await calendarCtag(await getCreds(), feed.caldavUrl!).catch(() => null);
        if (!full && ctag && ctag === feed.caldavCtag && !feed.lastSyncError) {
          skipped++;
          continue;
        }
        result = await pullCaldavFeed(client, await getCreds(), feed, active);
        saved.caldavCtag = ctag;
      } else {
        const r = await syncFeed(feed, full);
        if (r.skipped && !feed.lastSyncError) {
          skipped++;
          continue;
        }
        result = r;
        saved.contentHash = r.contentHash;
      }
      if (result.pushed) console.log(`ics-sync: ${feed.name}: re-sent ${result.pushed} app edit(s)`);
      if (result.created || result.updated || result.deleted || result.duplicatesRemoved)
        console.log(`ics-sync: ${feed.name}: ${JSON.stringify(result)}`);
      aggregate.totalEvents += result.total;
      aggregate.created += result.created;
      aggregate.updated += result.updated;
      aggregate.deleted += result.deleted + result.duplicatesRemoved;
      await client.models.homeCalendarFeed.update({
        id: feed.id,
        lastSyncedAt: new Date().toISOString(),
        lastSyncError: null,
        eventCount: result.total,
        ...saved,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`ics-sync: ${feed.name} failed:`, msg);
      aggregate.errors.push(`${feed.name}: ${msg}`);
      // Record but don't throw — other feeds should still sync.
      await client.models.homeCalendarFeed.update({
        id: feed.id,
        lastSyncError: msg.slice(0, 500),
      });
    }
  }

  // Events made in the app that calendar-push missed (it was down, or the
  // calendar was just linked): on the full runs only, since it reads every
  // upcoming event.
  if (full && active.some((f) => isTwoWayFeed(f) && f.writeNewEvents)) {
    try {
      const sent = await pushPendingNative(client, await getCreds(), active);
      if (sent) console.log(`ics-sync: sent ${sent} app event(s) to the calendar`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("ics-sync: sending app events failed:", msg);
      aggregate.errors.push(`new events: ${msg}`);
    }
  }

  if (full || aggregate.created || aggregate.updated || aggregate.deleted || aggregate.errors.length)
    console.log("ics-sync: summary", JSON.stringify({ ...aggregate, full, skipped }));
  return aggregate;
};
