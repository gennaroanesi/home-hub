/**
 * POST /api/calendar/icloud — the server half of the Calendar feeds page's
 * "Make two-way (iCloud)" form (components/icloud-connect-modal.tsx). Talks
 * to iCloud CalDAV and Secrets Manager; the page itself links the feed
 * (homeCalendarFeed.caldavUrl) and runs the first sync, as the signed-in user.
 *
 * Body { action }:
 *   "status"     → { appleId | null }  the saved account, if any (never the password)
 *   "calendars"  { appleId?, password? } → { appleId, calendars: [{ name, url, writable }] }
 *                with no appleId/password, uses the saved account
 *   "save"       { appleId, password } → { ok: true }  checks them against iCloud, then stores them
 *
 * The password is an Apple app-specific password (account.apple.com →
 * Sign-In and Security → App-Specific Passwords), never the Apple ID's own.
 */
import type { NextApiRequest, NextApiResponse } from "next";
import { withHomeUserAuth } from "@/lib/api-auth";
import { CaldavError, listCalendars, type CaldavCreds } from "@/lib/caldav";
import { findCaldavCreds, writeCaldavCreds } from "@/lib/caldav-secret";

function credsFrom(body: any): CaldavCreds | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  const appleId = typeof body?.appleId === "string" ? body.appleId.trim() : "";
  // App-specific passwords are shown as xxxx-xxxx-xxxx-xxxx; tolerate spaces.
  const password = typeof body?.password === "string" ? body.password.replace(/\s+/g, "") : "";
  return appleId && password ? { username: appleId, password } : null;
}

function iCloudError(err: unknown): string {
  if (err instanceof CaldavError && (err.status === 401 || err.status === 403)) {
    return "iCloud didn't accept that Apple ID and password. Use an app-specific password (account.apple.com → Sign-In and Security → App-Specific Passwords), not the Apple ID's own.";
  }
  return `Couldn't reach iCloud: ${err instanceof Error ? err.message : String(err)}`;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  res.setHeader("Cache-Control", "no-store");
  const action = req.body?.action;
  try {
    if (action === "status") {
      const saved = await findCaldavCreds();
      return res.status(200).json({ appleId: saved?.username ?? null });
    }
    if (action === "calendars") {
      const creds = credsFrom(req.body) ?? (await findCaldavCreds());
      if (!creds) return res.status(400).json({ error: "Enter the Apple ID and its app-specific password." });
      let calendars;
      try {
        calendars = await listCalendars(creds);
      } catch (err) {
        return res.status(400).json({ error: iCloudError(err) });
      }
      return res.status(200).json({ appleId: creds.username, calendars: calendars.map((c) => ({ name: c.name, url: c.url, writable: c.writable })) });
    }
    if (action === "save") {
      const creds = credsFrom(req.body);
      if (!creds) return res.status(400).json({ error: "Enter the Apple ID and its app-specific password." });
      try {
        await listCalendars(creds);
      } catch (err) {
        return res.status(400).json({ error: iCloudError(err) });
      }
      await writeCaldavCreds(creds);
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: "Unknown action" });
  } catch (err) {
    console.error("[api/calendar/icloud]", err);
    return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

export default withHomeUserAuth(handler);
