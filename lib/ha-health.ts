// One verdict for Settings → Home Assistant, the twin of lib/whatsapp-health.ts.
// Two directions matter: Home Hub → HA (camera pictures, device states and
// controls go through HASS_BASE_URL, the Nabu Casa remote URL), checked live
// by /api/ha/status; and HA → Home Hub (HA reports camera events through the
// API), seen in the recent camera events. Pure, so it's tested.
// Cards: web components/ha-health.tsx, phone mobile/components/HaHealthCard.tsx.

export type HaCheck = { ok: boolean; ms?: number | null; error?: string | null };

export type HaStatus = {
  configured: boolean;
  /** The host Home Hub calls (no token), e.g. "…ui.nabu.casa". */
  host?: string | null;
  /** GET /api/config: HA answering at all. */
  api?: (HaCheck & { version?: string | null; locationName?: string | null; state?: string | null }) | null;
  /** UniFi Protect's config entry in HA (camera pictures come from it). */
  protect?: (HaCheck & { state?: string | null }) | null;
  errors?: string[];
};

/** A recent camera event, as list_camera_events gives it. */
export type CameraEventLite = { occurredAt: string; snapshotKey?: string | null; problem?: string | null };

export type HaVerdict = { level: "ok" | "warn" | "down"; title: string; detail: string };

/** No camera event from HA for this long is worth a look (the doorbell sees someone most days). */
export const QUIET_EVENTS_MS = 3 * 86400_000;

/** A camera event whose picture failed because HA couldn't be reached. */
export function unreachedEvent(e: CameraEventLite): boolean {
  return !e.snapshotKey && /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|timed? ?out|HTTP 5\d\d/i.test(e.problem ?? "");
}

/** What the camera events say: the last one, the last with a picture, and the failures since then. */
export function cameraSignal(events: CameraEventLite[]): { lastEventAt: string | null; lastPictureAt: string | null; failedSince: number } {
  const sorted = [...events].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  const lastPicture = sorted.find((e) => e.snapshotKey);
  const failedSince = sorted.filter((e) => (!lastPicture || e.occurredAt > lastPicture.occurredAt) && unreachedEvent(e)).length;
  return { lastEventAt: sorted[0]?.occurredAt ?? null, lastPictureAt: lastPicture?.occurredAt ?? null, failedSince };
}

/** A fetch error in plain words: what broke and the usual reason. */
export function explainHaError(error: string | null | undefined): string {
  const e = error ?? "";
  if (/before secure TLS connection|ECONNRESET|socket hang up/i.test(e)) return "The connection was cut before it started: Nabu Casa remote access is off, signed out or waiting on a Home Assistant update.";
  if (/HTTP 401|HTTP 403/i.test(e)) return "Home Assistant refused Home Hub's token (HASS_TOKEN): it was deleted or expired.";
  if (/ENOTFOUND|EAI_AGAIN/i.test(e)) return "The Home Assistant address doesn't resolve (HASS_BASE_URL).";
  if (/timed? ?out|ETIMEDOUT|aborted/i.test(e)) return "Home Assistant didn't answer in time: it may be down, restarting or offline.";
  if (/HTTP 5\d\d/i.test(e)) return "Home Assistant (or Nabu Casa) answered with a server error: it may be restarting.";
  return e || "No answer.";
}

export function haVerdict(s: HaStatus, events: CameraEventLite[] | null, now = new Date()): HaVerdict {
  if (!s.configured) return { level: "down", title: "Not set up", detail: "The web app has no HASS_BASE_URL / HASS_TOKEN." };
  const cams = events ? cameraSignal(events) : null;
  if (!s.api?.ok) {
    const failing = cams?.failedSince ? ` ${cams.failedSince} camera event${cams.failedSince === 1 ? "" : "s"} came in without a picture.` : "";
    return {
      level: "down",
      title: "Home Hub can't reach Home Assistant",
      detail: `${explainHaError(s.api?.error)} Camera pictures, device states and controls stop until it's back.${failing}`,
    };
  }
  if (s.protect && !s.protect.ok) return { level: "warn", title: "Connected, but UniFi Protect isn't loaded", detail: `${s.protect.error ?? `Its integration is ${s.protect.state ?? "not loaded"}`}: camera pictures can't be fetched.` };
  if (cams && cams.failedSince > 0) {
    return { level: "warn", title: "Connected now, but recent camera pictures failed", detail: `${cams.failedSince} event${cams.failedSince === 1 ? "" : "s"} since the last picture couldn't reach Home Assistant. They can be redone from the recording (reanalyze).` };
  }
  if (cams && (!cams.lastEventAt || now.getTime() - Date.parse(cams.lastEventAt) > QUIET_EVENTS_MS)) {
    return { level: "warn", title: "Connected, but no camera events lately", detail: "Home Assistant hasn't reported a camera event in over 3 days: check its automations that call Home Hub." };
  }
  const v = s.api.version ? `Home Assistant ${s.api.version}` : "Home Assistant";
  return { level: "ok", title: "Connected to Home Assistant", detail: `${v} answered${s.api.ms != null ? ` in ${(s.api.ms / 1000).toFixed(1)} s` : ""}; cameras and devices work.` };
}
