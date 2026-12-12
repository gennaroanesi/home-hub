// Settings → Home Assistant health: can Home Hub reach HA right now, through
// the same address the camera pictures and device controls use
// (HASS_BASE_URL, the Nabu Casa remote URL)? And is UniFi Protect loaded in
// it? The verdict and the camera-event side are lib/ha-health.ts.
import { withHomeUserAuth } from "@/lib/api-auth";
import type { HaStatus } from "@/lib/ha-health";

const BASE = (process.env.HASS_BASE_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.HASS_TOKEN ?? "";

/** The error and its cause ("fetch failed: … (ECONNRESET)"), which says what really broke. */
function errorText(e: unknown): string {
  const err = e as { message?: string; cause?: { message?: string; code?: string } };
  const cause = err?.cause ? `: ${err.cause.message ?? ""}${err.cause.code ? ` (${err.cause.code})` : ""}` : "";
  return `${err?.message ?? String(e)}${cause}`;
}

async function call(path: string): Promise<{ ok: boolean; ms: number; body?: any; error?: string }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const start = Date.now();
  try {
    const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(10_000) });
    const ms = Date.now() - start;
    if (!res.ok) return { ok: false, ms, error: `HTTP ${res.status}` };
    return { ok: true, ms, body: await res.json().catch(() => null) };
  } catch (e) {
    return { ok: false, ms: Date.now() - start, error: errorText(e) };
  }
}

export default withHomeUserAuth(async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!BASE || !TOKEN) return res.json({ configured: false } satisfies HaStatus);
  const host = (() => {
    try {
      return new URL(BASE).host;
    } catch {
      return null;
    }
  })();
  const config = await call("/api/config");
  const out: HaStatus = {
    configured: true,
    host,
    api: { ok: config.ok, ms: config.ms, error: config.error ?? null, version: config.body?.version ?? null, locationName: config.body?.location_name ?? null, state: config.body?.state ?? null },
    protect: null,
  };
  if (config.ok) {
    const entries = await call("/api/config/config_entries/entry?domain=unifiprotect");
    if (entries.ok && Array.isArray(entries.body)) {
      const states: string[] = entries.body.map((x: { state?: string }) => x.state ?? "unknown");
      out.protect = states.length
        ? { ok: states.some((s) => s === "loaded"), state: states.join(", ") }
        : { ok: false, state: "missing", error: "UniFi Protect isn't set up in Home Assistant" };
    } else if (!entries.ok) {
      // The token may not be allowed to list integrations: not a failure of Protect itself.
      out.errors = [`Couldn't check UniFi Protect: ${entries.error}`];
    }
  }
  return res.json(out);
});
