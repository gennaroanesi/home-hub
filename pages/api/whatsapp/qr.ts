// The bot's QR page for linking WhatsApp, shown inside Settings → WhatsApp
// (an iframe). Home users only; the bot's own token stays on the server.
import { withHomeUserAuth } from "@/lib/api-auth";
import { botQrHtml, findBotTask } from "@/lib/whatsapp-bot";

export default withHomeUserAuth(async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  try {
    const task = await findBotTask();
    if (!task?.ip || task.lastStatus !== "RUNNING") {
      return res.status(503).send(`<p style="font-family:sans-serif;padding:24px">The bot isn't running (${task?.lastStatus ?? "no task"}). Restart it, then reload this.</p><script>setTimeout(()=>location.reload(),10000)</script>`);
    }
    const { status, html } = await botQrHtml(task.ip);
    return res.status(status).send(html);
  } catch (e: any) {
    return res.status(502).send(`<p style="font-family:sans-serif;padding:24px">Couldn't reach the bot: ${String(e?.message ?? e).replace(/</g, "&lt;")}</p>`);
  }
});
