/**
 * POST /api/devices/sensitivity  { entityId, sensitivity }
 *
 * Changes a device's sensitivity tier (READ_ONLY / LOW / MEDIUM / HIGH)
 * after the caller approves a Duo push on their own linked account.
 * The enforced tier lives in Secrets Manager (lib/device-tiers-server.ts),
 * which only this route writes; homeDevice.sensitivity is updated too, as
 * the mirror the pages show.
 */

import type { NextApiRequest, NextApiResponse } from "next";
import { preauth, pushAndWait } from "@/lib/duo-server";
import { withHomeUserAuth, type AuthedUser } from "@/lib/api-auth";
import { duoUsernameFor } from "@/lib/document-access";
import { appsyncAsUser } from "@/lib/appsync-as-user";
import { asTier, loadDeviceTiers, writeDeviceTiers } from "@/lib/device-tiers-server";

type Row = { id: string; entityId: string; sensitivity: string | null };

async function deviceRows(accessToken: string): Promise<Row[]> {
  const rows: Row[] = [];
  let nextToken: string | null = null;
  do {
    const data: { listHomeDevices: { items: Row[]; nextToken: string | null } } = await appsyncAsUser(
      accessToken,
      `query Q($next: String) { listHomeDevices(limit: 1000, nextToken: $next) { items { id entityId sensitivity } nextToken } }`,
      { next: nextToken },
    );
    rows.push(...data.listHomeDevices.items);
    nextToken = data.listHomeDevices.nextToken;
  } while (nextToken);
  return rows;
}

async function handler(req: NextApiRequest, res: NextApiResponse, user: AuthedUser) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { entityId, sensitivity, deviceName } = req.body ?? {};
  const tier = asTier(sensitivity);
  if (!entityId || !tier) return res.status(400).json({ error: "entityId and sensitivity (READ_ONLY / LOW / MEDIUM / HIGH) are required" });

  try {
    const duoUsername = await duoUsernameFor(user.accessToken, user.username);
    if (!duoUsername) return res.status(403).json({ error: "Link your Duo account in /security first." });
    const pre = await preauth(duoUsername);
    if (pre.result !== "auth" && pre.result !== "allow") return res.status(403).json({ error: `Duo preauth: ${pre.status_msg ?? pre.result}` });
    if (pre.result === "auth") {
      // 20s: inside Amplify's ~28s SSR limit (see documents/download.ts).
      const r = await pushAndWait({
        username: duoUsername,
        pushinfo: { Action: `Set sensitivity to ${sensitivity}`, Device: String(deviceName ?? entityId).slice(0, 100), Source: "Home Hub" },
        maxWaitMs: 20_000,
      });
      if (r.result === "waiting") return res.status(403).json({ error: `No approval from ${duoUsername}'s phone within 20 seconds — try again.` });
      if (r.result !== "allow") return res.status(403).json({ error: `Duo push ${r.result}: ${r.status_msg}` });
    }
    const rows = await deviceRows(user.accessToken);
    const device = rows.find((d) => d.entityId === entityId);
    if (!device) return res.status(404).json({ error: `${entityId} isn't one of the household's devices` });
    const tiers = await loadDeviceTiers(async () => rows);
    if (tier === "READ_ONLY") delete tiers[entityId];
    else tiers[entityId] = tier;
    await writeDeviceTiers(tiers);
    // The mirror the pages read.
    await appsyncAsUser(
      user.accessToken,
      `mutation M($input: UpdateHomeDeviceInput!) { updateHomeDevice(input: $input) { id } }`,
      { input: { id: device.id, sensitivity: tier } },
    );
    console.log(`[device-tier] ${entityId} → ${tier} by ${user.username}`);
    return res.status(200).json({ ok: true, sensitivity: tier });
  } catch (err) {
    console.error("Device sensitivity error:", err);
    return res.status(500).json({ error: err instanceof Error ? err.message : "Internal error" });
  }
}

export default withHomeUserAuth(handler);
