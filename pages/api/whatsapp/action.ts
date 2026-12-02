// Settings → WhatsApp buttons: restart the bot, or forget its login and
// restart (a new QR to scan).
import { withHomeUserAuth } from "@/lib/api-auth";
import { relinkBot, restartBot } from "@/lib/whatsapp-bot";

export default withHomeUserAuth(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const action = (req.body ?? {}).action;
  try {
    if (action === "restart") await restartBot();
    else if (action === "relink") await relinkBot();
    else return res.status(400).json({ error: "action must be restart or relink" });
    return res.json({ ok: true });
  } catch (e: any) {
    return res.status(500).json({ error: e?.message ?? String(e) });
  }
});
