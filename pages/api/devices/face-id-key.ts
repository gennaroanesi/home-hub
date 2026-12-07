/**
 * /api/devices/face-id-key — a phone's Face ID key for locks and the garage
 * (lib/device-action-auth.ts, lib/device-keys-server.ts).
 *
 * GET              → { keys: [{ id, name, createdAt }] } (the caller's own)
 * POST { publicKey, name } → after the caller approves a Duo push:
 *                    { key: { id, name, createdAt } }
 * DELETE { keyId } → removes one of the caller's own keys
 *
 * Registering needs Duo so a stolen sign-in can't add its own key.
 */

import type { NextApiRequest, NextApiResponse } from "next";
import { preauth, pushAndWait } from "@/lib/duo-server";
import { withHomeUserAuth, type AuthedUser } from "@/lib/api-auth";
import { duoUsernameFor } from "@/lib/document-access";
import { addDeviceKey, publicKeyProblem, readDeviceKeys, removeDeviceKey } from "@/lib/device-keys-server";

const brief = (k: { id: string; name: string; createdAt: string }) => ({ id: k.id, name: k.name, createdAt: k.createdAt });

async function handler(req: NextApiRequest, res: NextApiResponse, user: AuthedUser) {
  try {
    if (req.method === "GET") {
      const keys = (await readDeviceKeys()).filter((k) => k.username === user.username);
      return res.status(200).json({ keys: keys.map(brief) });
    }
    if (req.method === "DELETE") {
      const { keyId } = req.body ?? {};
      if (!keyId) return res.status(400).json({ error: "keyId required" });
      return (await removeDeviceKey(user.username, String(keyId))) ? res.status(200).json({ ok: true }) : res.status(404).json({ error: "No such key" });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    const { publicKey, name } = req.body ?? {};
    const problem = publicKeyProblem(publicKey);
    if (problem) return res.status(400).json({ error: problem });

    const duoUsername = await duoUsernameFor(user.accessToken, user.username);
    if (!duoUsername) return res.status(403).json({ error: "Link your Duo account in /security first." });
    const pre = await preauth(duoUsername);
    if (pre.result !== "auth" && pre.result !== "allow") return res.status(403).json({ error: `Duo preauth: ${pre.status_msg ?? pre.result}` });
    if (pre.result === "auth") {
      // 20s: inside Amplify's ~28s SSR limit (see documents/download.ts).
      const r = await pushAndWait({ username: duoUsername, pushinfo: { Action: "Use Face ID for locks and the garage on this phone", Source: "Home Hub" }, maxWaitMs: 20_000 });
      if (r.result === "waiting") return res.status(403).json({ error: `No approval from ${duoUsername}'s phone within 20 seconds — try again.` });
      if (r.result !== "allow") return res.status(403).json({ error: `Duo push ${r.result}: ${r.status_msg}` });
    }
    const key = await addDeviceKey(user.username, publicKey, String(name ?? "Phone"));
    return res.status(200).json({ key: brief(key) });
  } catch (err) {
    console.error("Face ID key error:", err);
    return res.status(500).json({ error: err instanceof Error ? err.message : "Internal error" });
  }
}

export default withHomeUserAuth(handler);
