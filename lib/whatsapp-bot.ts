// Server-side helpers for Settings → WhatsApp (pages/api/whatsapp/*): find
// the bot's ECS task, ask it for its health / QR, restart it. Server only
// (AWS SDK + the QR token); the page talks to the API routes.

import { DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DescribeServicesCommand, DescribeTasksCommand, ECSClient, ListTasksCommand, UpdateServiceCommand } from "@aws-sdk/client-ecs";

const REGION = "us-east-1";
const ecs = new ECSClient({ region: REGION });
const s3 = new S3Client({ region: REGION });

export const botCluster = () => process.env.WHATSAPP_BOT_CLUSTER_ARN || null;
export const botServiceName = () => process.env.WHATSAPP_BOT_SERVICE || null;

/** What the bot's GET /health returns (whatsapp-bot/src/qr-server.ts); older images only send `status`. */
export type BotHealth = {
  status: string;
  waitingForScan?: boolean;
  startedAt?: string;
  connectedAt?: string | null;
  disconnectedAt?: string | null;
  lastDisconnectReason?: string | null;
  loggedOut?: boolean;
  qrSince?: string | null;
  lastInboundAt?: string | null;
  lastOutboundAt?: string | null;
};

export type BotTask = { lastStatus: string | null; startedAt: string | null; ip: string | null };

/** The running (or starting) bot task, if any. */
export async function findBotTask(): Promise<BotTask | null> {
  const cluster = botCluster();
  if (!cluster) return null;
  const list = await ecs.send(new ListTasksCommand({ cluster }));
  if (!list.taskArns?.length) return null;
  const desc = await ecs.send(new DescribeTasksCommand({ cluster, tasks: list.taskArns }));
  const tasks = (desc.tasks ?? []).sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  const t = tasks.find((x) => x.lastStatus === "RUNNING") ?? tasks[0];
  if (!t) return null;
  const ip =
    t.attachments?.find((a) => a.type === "ElasticNetworkInterface")?.details?.find((d) => d.name === "publicIPv4Address")?.value ?? null;
  return { lastStatus: t.lastStatus ?? null, startedAt: t.startedAt?.toISOString() ?? null, ip };
}

export async function describeBotService(): Promise<{ desired: number; running: number; pending: number; rolling: boolean } | null> {
  const cluster = botCluster();
  const service = botServiceName();
  if (!cluster || !service) return null;
  const res = await ecs.send(new DescribeServicesCommand({ cluster, services: [service] }));
  const s = res.services?.[0];
  if (!s) return null;
  return {
    desired: s.desiredCount ?? 0,
    running: s.runningCount ?? 0,
    pending: s.pendingCount ?? 0,
    rolling: (s.deployments ?? []).some((d) => d.rolloutState === "IN_PROGRESS"),
  };
}

export async function botHealth(ip: string): Promise<BotHealth | null> {
  try {
    const r = await fetch(`http://${ip}:8080/health`, { signal: AbortSignal.timeout(4000) });
    return r.ok ? ((await r.json()) as BotHealth) : null;
  } catch {
    return null;
  }
}

/** The bot's QR page (HTML), behind its token. */
export async function botQrHtml(ip: string): Promise<{ status: number; html: string }> {
  const token = process.env.QR_ACCESS_TOKEN;
  if (!token) return { status: 500, html: "<p>QR_ACCESS_TOKEN isn't set on the web app (Amplify Hosting env), so the QR can't be fetched.</p>" };
  const r = await fetch(`http://${ip}:8080/qr?token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(5000) });
  return { status: r.status, html: await r.text() };
}

/** Start a fresh task (and stop the old one). */
export async function restartBot(): Promise<void> {
  const cluster = botCluster();
  const service = botServiceName();
  if (!cluster || !service) throw new Error("The bot's cluster / service isn't configured on the web app");
  await ecs.send(new UpdateServiceCommand({ cluster, service, forceNewDeployment: true }));
}

/** Forget the linked-device login, then restart: the new task shows a QR to scan. */
export async function relinkBot(): Promise<void> {
  const bucket = process.env.HOME_HUB_BUCKET;
  if (!bucket) throw new Error("HOME_HUB_BUCKET isn't set on the web app");
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: "whatsapp-bot/auth/creds.json" }));
  await restartBot();
}
