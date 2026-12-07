/**
 * POST /api/devices/sensitivity  { entityId, sensitivity }
 *
 * Changes a device's sensitivity tier (READ_ONLY / LOW / MEDIUM / HIGH)
 * after the caller approves a Duo push on their own linked account.
 * Signed-in users can only read homeDevice.sensitivity, so this is the one
 * way to change it: the agent Lambda writes it (its deviceSensitivity event).
 */

import type { NextApiRequest, NextApiResponse } from "next";
import { preauth, pushAndWait } from "@/lib/duo-server";
import { withHomeUserAuth, type AuthedUser } from "@/lib/api-auth";
import { duoUsernameFor } from "@/lib/document-access";
import { invokeAgent } from "@/lib/external-api";

const TIERS = new Set(["READ_ONLY", "LOW", "MEDIUM", "HIGH"]);

async function handler(req: NextApiRequest, res: NextApiResponse, user: AuthedUser) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { entityId, sensitivity, deviceName } = req.body ?? {};
  if (!entityId || !TIERS.has(sensitivity)) return res.status(400).json({ error: "entityId and sensitivity (READ_ONLY / LOW / MEDIUM / HIGH) are required" });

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
    const out = await invokeAgent<{ ok?: boolean; error?: string }>({ deviceSensitivity: { entityId, sensitivity, username: user.username } });
    if (out?.error) return res.status(400).json({ error: out.error });
    return res.status(200).json({ ok: true, sensitivity });
  } catch (err) {
    console.error("Device sensitivity error:", err);
    return res.status(500).json({ error: err instanceof Error ? err.message : "Internal error" });
  }
}

export default withHomeUserAuth(handler);
