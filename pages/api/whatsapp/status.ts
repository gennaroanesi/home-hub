// Settings → WhatsApp health: the bot's ECS task and service, and what the
// bot itself reports (connected, waiting for a QR scan, logged out…).
import { withHomeUserAuth } from "@/lib/api-auth";
import { botCluster, botHealth, describeBotService, findBotTask } from "@/lib/whatsapp-bot";

export default withHomeUserAuth(async (_req, res) => {
  if (!botCluster()) return res.json({ configured: false });
  const errors: string[] = [];
  const [task, service] = await Promise.all([
    findBotTask().catch((e) => (errors.push(`task: ${e?.message ?? e}`), null)),
    describeBotService().catch((e) => (errors.push(`service: ${e?.message ?? e}`), null)),
  ]);
  const health = task?.ip && task.lastStatus === "RUNNING" ? await botHealth(task.ip) : null;
  res.setHeader("Cache-Control", "no-store");
  return res.json({
    configured: true,
    task: task ? { lastStatus: task.lastStatus, startedAt: task.startedAt } : null,
    service,
    health,
    canRestart: !!process.env.WHATSAPP_BOT_SERVICE,
    errors,
  });
});
