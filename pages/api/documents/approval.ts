/**
 * POST /api/documents/approval   { documentIds: string[] }
 *
 * One Duo push to the caller's own phone for several documents at once
 * (saving a trip's documents on the phone for offline use), returning a
 * 5-minute approval token that `X-Document-Approval` accepts on
 * GET /api/documents/<id>/content for each of the sensitive ones (poll the
 * first until it stops saying waiting).
 *   202 { approval, duoUsername, documentIds }   push sent; documentIds = the sensitive ones
 *   200 { approval: null }                       none of them is sensitive
 */

import type { NextApiRequest, NextApiResponse } from "next";
import { withHomeUserAuth, type AuthedUser } from "@/lib/api-auth";
import { preauth, pushAuth, approvalSigningKey } from "@/lib/duo-server";
import { APPROVAL_TTL_MS, signApproval } from "@/lib/document-approval";
import { documentIsSensitive } from "@/lib/documents";
import { duoUsernameFor, loadDocumentAs } from "@/lib/document-access";

const MAX_DOCUMENTS = 30;

async function handler(req: NextApiRequest, res: NextApiResponse, user: AuthedUser) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const raw = (req.body ?? {}).documentIds;
  const ids = Array.isArray(raw) ? [...new Set(raw.filter((x: unknown): x is string => typeof x === "string" && x.length > 0))] : [];
  if (ids.length === 0) return res.status(400).json({ error: "documentIds is required" });
  if (ids.length > MAX_DOCUMENTS) return res.status(400).json({ error: `At most ${MAX_DOCUMENTS} documents at once` });

  try {
    const docs = await Promise.all(ids.map((id) => loadDocumentAs(user.accessToken, id)));
    if (docs.some((d) => !d)) return res.status(404).json({ error: "No such document" });
    const sensitive = docs.filter((d) => d && documentIsSensitive(d)).map((d) => d!);
    if (sensitive.length === 0) return res.status(200).json({ approval: null });

    const duoUsername = await duoUsernameFor(user.accessToken, user.username);
    if (!duoUsername) return res.status(403).json({ error: "Link your Duo account in /security first." });
    const pre = await preauth(duoUsername);
    if (pre.result === "deny") return res.status(403).json({ error: "Duo account is locked or denied" });
    if (pre.result === "enroll") {
      return res.status(403).json({ error: "Duo account is not fully enrolled — complete enrollment in Duo Mobile first" });
    }
    const titles = sensitive.map((d) => d.title).join(", ");
    const push = await pushAuth({
      username: duoUsername,
      pushinfo: {
        Action: "Save documents on your phone for offline use",
        Documents: titles.length > 100 ? `${titles.slice(0, 97)}…` : titles,
        Count: String(sensitive.length),
        Source: "Home Hub",
      },
      async: "1",
    });
    if (!push.txid) return res.status(502).json({ error: "Duo didn't start the push — try again." });

    const documentIds = sensitive.map((d) => d.id);
    const approval = signApproval(
      { txid: push.txid, documentId: documentIds[0], documentIds, sub: user.sub, exp: Date.now() + APPROVAL_TTL_MS },
      await approvalSigningKey(),
    );
    return res.status(202).json({ approval, duoUsername, documentIds });
  } catch (err) {
    console.error("Document batch approval error:", err);
    return res.status(500).json({ error: err instanceof Error ? err.message : "Internal server error" });
  }
}

export default withHomeUserAuth(handler);
