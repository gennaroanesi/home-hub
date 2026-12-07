/**
 * GET /api/devices/states
 *
 * Live Home Assistant state of the household's devices (the homeDevice
 * rows the caller can read), for the phone's Home devices and map screens:
 * they come here instead of holding a Home Assistant token.
 *
 * Response: { states: [{ entity_id, state, attributes, last_changed }], haUrl }
 * (haUrl: Home Assistant's public address, for "open in Home Assistant").
 */

import type { NextApiRequest, NextApiResponse } from "next";
import { withHomeUserAuth, type AuthedUser } from "@/lib/api-auth";
import { appsyncAsUser } from "@/lib/appsync-as-user";

const HASS_BASE_URL = process.env.HASS_BASE_URL ?? "";
const HASS_TOKEN = process.env.HASS_TOKEN ?? "";

type HaState = { entity_id: string; state: string; attributes: Record<string, unknown>; last_changed?: string };

async function deviceIds(accessToken: string): Promise<Set<string>> {
  const ids = new Set<string>();
  let nextToken: string | null = null;
  do {
    const data: { listHomeDevices: { items: Array<{ entityId: string }>; nextToken: string | null } } = await appsyncAsUser(
      accessToken,
      `query Q($nextToken: String) { listHomeDevices(limit: 1000, nextToken: $nextToken) { items { entityId } nextToken } }`,
      { nextToken },
    );
    for (const d of data.listHomeDevices.items) ids.add(d.entityId);
    nextToken = data.listHomeDevices.nextToken;
  } while (nextToken);
  return ids;
}

async function handler(req: NextApiRequest, res: NextApiResponse, user: AuthedUser) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  if (!HASS_BASE_URL || !HASS_TOKEN) return res.status(500).json({ error: "HASS_BASE_URL or HASS_TOKEN not configured" });
  try {
    const [ids, ha] = await Promise.all([
      deviceIds(user.accessToken),
      fetch(`${HASS_BASE_URL}/api/states`, { headers: { Authorization: `Bearer ${HASS_TOKEN}` } }),
    ]);
    if (!ha.ok) return res.status(502).json({ error: `Home Assistant: HTTP ${ha.status}` });
    const all = (await ha.json()) as HaState[];
    const states = all
      .filter((s) => ids.has(s.entity_id))
      .map((s) => ({ entity_id: s.entity_id, state: s.state, attributes: s.attributes, last_changed: s.last_changed }));
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ states, haUrl: HASS_BASE_URL.replace(/\/+$/, "") });
  } catch (err) {
    console.error("Device states error:", err);
    return res.status(500).json({ error: err instanceof Error ? err.message : "Internal error" });
  }
}

export default withHomeUserAuth(handler);
