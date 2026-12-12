// Settings → Home Assistant: "Redo failed pictures". One camera event per
// call: reanalyze_camera_event runs on the agent Lambda (the one with Home
// Assistant access; the ops Lambda has none), which takes the picture again
// from Protect's recording. No push is sent for a redone event.
import { withHomeUserAuth } from "@/lib/api-auth";
import { invokeAgent } from "@/lib/external-api";

export default withHomeUserAuth(async (req, res, user) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const eventId = typeof req.body?.eventId === "string" ? req.body.eventId : "";
  if (!eventId) return res.status(400).json({ error: "eventId is required" });
  try {
    const out = await invokeAgent<{ result?: { event?: { snapshotKey?: string | null; problem?: string | null } }; error?: string }>({
      apiTool: { name: "reanalyze_camera_event", input: { eventId }, sender: user.username },
    });
    if (out.error) return res.status(400).json({ error: out.error });
    const e = out.result?.event;
    return res.json({ picture: !!e?.snapshotKey, problem: e?.problem ?? null });
  } catch (err) {
    return res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
