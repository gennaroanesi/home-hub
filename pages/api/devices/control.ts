/**
 * POST /api/devices/control
 *
 * Runs a Home Assistant service on a device, for the web (Devices page,
 * house map) and the phone (Home devices, map) alike: the token stays here
 * (HASS_TOKEN on the compute role), never on a phone.
 *
 * The device's tier comes from the enforced store (Secrets Manager,
 * lib/device-tiers-server.ts; the homeDevice row only mirrors it), never from
 * the request. A HIGH-sensitivity device (locks, the garage) needs
 * one of:
 *   - faceId: { keyId, ts, signature } — the phone's Face ID-protected key
 *     signing this exact action (lib/device-action-auth.ts), registered once
 *     with Duo (/api/devices/face-id-key);
 *   - otherwise a Duo push to the caller's own linked Duo account.
 *
 * Body: { entityId, service, serviceData?, faceId? }
 * (Sensitivity itself changes through /api/devices/sensitivity.)
 *
 * Env: HASS_BASE_URL (e.g. https://xxx.ui.nabu.casa), HASS_TOKEN.
 */

import type { NextApiRequest, NextApiResponse } from "next";
import { preauth, pushAndWait } from "@/lib/duo-server";
import { withHomeUserAuth, type AuthedUser } from "@/lib/api-auth";
import { appsyncAsUser } from "@/lib/appsync-as-user";
import { duoUsernameFor } from "@/lib/document-access";
import { checkFaceIdProof, readDeviceKeys, type FaceIdProof } from "@/lib/device-keys-server";
import { loadDeviceTiers, tierOf } from "@/lib/device-tiers-server";

const HASS_BASE_URL = process.env.HASS_BASE_URL ?? "";
const HASS_TOKEN = process.env.HASS_TOKEN ?? "";

// A signature is good once (per server instance) inside its minute.
const usedSignatures = new Map<string, number>();

async function callHassService(domain: string, service: string, data: Record<string, unknown>): Promise<unknown> {
  const url = `${HASS_BASE_URL}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${HASS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error(`HA ${domain}.${service} failed: ${res.status} ${await res.text()}`);
  return res.json();
}

/** Every row's mirrored tier: only read the first time, to seed the store. */
async function allDeviceTiers(accessToken: string): Promise<Array<{ entityId: string; sensitivity: string | null }>> {
  const rows: Array<{ entityId: string; sensitivity: string | null }> = [];
  let next: string | null = null;
  do {
    const data: { listHomeDevices: { items: typeof rows; nextToken: string | null } } = await appsyncAsUser(
      accessToken,
      `query Q($next: String) { listHomeDevices(limit: 1000, nextToken: $next) { items { entityId sensitivity } nextToken } }`,
      { next },
    );
    rows.push(...data.listHomeDevices.items);
    next = data.listHomeDevices.nextToken;
  } while (next);
  return rows;
}

async function deviceFor(accessToken: string, entityId: string) {
  const data = await appsyncAsUser<{ listHomeDevices: { items: Array<{ entityId: string; domain: string | null; sensitivity: string | null; friendlyName: string | null }> } }>(
    accessToken,
    `query Q($entityId: String!) { listHomeDevices(filter: { entityId: { eq: $entityId } }, limit: 1000) { items { entityId domain sensitivity friendlyName } } }`,
    { entityId },
  );
  return data.listHomeDevices.items.find((d) => d.entityId === entityId) ?? null;
}

/** Null when the caller approved the Duo push, else the reason. */
async function duoApproval(user: AuthedUser, action: string): Promise<string | null> {
  const duoUsername = await duoUsernameFor(user.accessToken, user.username);
  if (!duoUsername) return "Link your Duo account in /security first.";
  const pre = await preauth(duoUsername);
  if (pre.result !== "auth" && pre.result !== "allow") return `Duo preauth: ${pre.status_msg ?? pre.result}`;
  if (pre.result === "allow") return null;
  // 20s: inside Amplify's ~28s SSR limit (see documents/download.ts).
  const r = await pushAndWait({ username: duoUsername, pushinfo: { Action: action, Source: "Home Hub" }, maxWaitMs: 20_000 });
  if (r.result === "waiting") return `No approval from ${duoUsername}'s phone within 20 seconds — try again.`;
  return r.result === "allow" ? null : `Duo push ${r.result}: ${r.status_msg}`;
}

async function handler(req: NextApiRequest, res: NextApiResponse, user: AuthedUser) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { entityId, service, serviceData, faceId } = (req.body ?? {}) as {
    entityId?: string;
    service?: string;
    serviceData?: Record<string, unknown>;
    faceId?: FaceIdProof;
  };
  if (!entityId || !service) return res.status(400).json({ error: "entityId and service are required" });

  try {
    if (!HASS_BASE_URL || !HASS_TOKEN) return res.status(500).json({ error: "HASS_BASE_URL or HASS_TOKEN not configured" });

    const device = await deviceFor(user.accessToken, entityId);
    if (!device) return res.status(404).json({ error: `${entityId} isn't one of the household's devices` });
    // The enforced tier (missing = READ_ONLY), seeded from the rows once.
    const sensitivity = tierOf(await loadDeviceTiers(() => allDeviceTiers(user.accessToken)), entityId);
    if (sensitivity === "READ_ONLY") return res.status(403).json({ error: `${device.friendlyName ?? entityId} is read-only` });

    let via: "face_id" | "duo" | null = null;
    if (sensitivity === "HIGH") {
      if (faceId) {
        const keys = await readDeviceKeys();
        const why = checkFaceIdProof({ username: user.username, entityId, service, serviceData }, faceId, keys);
        if (why) return res.status(403).json({ error: why, faceIdRejected: true });
        const now = Date.now();
        for (const [sig, at] of usedSignatures) if (now - at > 120_000) usedSignatures.delete(sig);
        if (usedSignatures.has(faceId.signature)) return res.status(403).json({ error: "This approval was already used" });
        usedSignatures.set(faceId.signature, now);
        via = "face_id";
      } else {
        const why = await duoApproval(user, `${service} ${device.friendlyName ?? entityId}`);
        if (why) return res.status(403).json({ error: why });
        via = "duo";
      }
    }

    const domain = device.domain || entityId.split(".")[0];
    const result = await callHassService(domain, service, { entity_id: entityId, ...(serviceData ?? {}) });
    return res.status(200).json({ success: true, entityId, service, via, result });
  } catch (err) {
    console.error("Device control error:", err);
    return res.status(500).json({ error: err instanceof Error ? err.message : "Internal error" });
  }
}

export default withHomeUserAuth(handler);
