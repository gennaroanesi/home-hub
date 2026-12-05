// One verdict for Settings → WhatsApp from what the status API and the
// outbound queue say (pages/api/whatsapp/status.ts). Pure, so it's tested.

import type { BotHealth } from "./whatsapp-bot";

export type WhatsappStatus = {
  configured: boolean;
  task?: { lastStatus: string | null; startedAt: string | null } | null;
  service?: { desired: number; running: number; pending: number; rolling: boolean } | null;
  health?: BotHealth | null;
  canRestart?: boolean;
  errors?: string[];
};

/** The bot's own report (homeBotStatus): trusted while its heartbeat is fresh. */
export type BotReport = BotHealth & { heartbeatAt?: string | null; groupJid?: string | null; qr?: string | null };
export const HEARTBEAT_STALE_MS = 3 * 60_000;

/** The bot's report if it's recent, else what /health said (if anything). */
export function currentHealth(report: BotReport | null | undefined, fromHttp: BotHealth | null | undefined, now = new Date()): BotReport | null {
  if (report?.heartbeatAt && now.getTime() - new Date(report.heartbeatAt).getTime() < HEARTBEAT_STALE_MS) return report;
  return fromHttp ?? null;
}

export type Verdict = { level: "ok" | "warn" | "down"; title: string; detail: string; showQr: boolean };

/** A queued message older than this means delivery is stuck. */
export const STUCK_MS = 10 * 60_000;

export function whatsappVerdict(s: WhatsappStatus, queue: { pending: number; oldestPendingAt: string | null }, now = new Date()): Verdict {
  const stuck = queue.oldestPendingAt ? now.getTime() - new Date(queue.oldestPendingAt).getTime() > STUCK_MS : false;
  const queued = queue.pending ? ` ${queue.pending} message${queue.pending === 1 ? "" : "s"} waiting to go out.` : "";
  if (!s.configured) return { level: "down", title: "Not set up", detail: "The web app doesn't know the bot's cluster (WHATSAPP_BOT_CLUSTER_ARN).", showQr: false };
  if (s.service && s.service.desired === 0) return { level: "down", title: "The bot is switched off", detail: `Its service is set to 0 tasks.${queued}`, showQr: false };
  if (!s.task) return { level: "down", title: "The bot isn't running", detail: `No task in the cluster${s.service?.rolling ? " (a deploy is in progress)" : ""}. Restart it.${queued}`, showQr: false };
  if (s.task.lastStatus !== "RUNNING") return { level: "warn", title: `The bot is ${String(s.task.lastStatus ?? "starting").toLowerCase()}`, detail: `Give it a minute.${queued}`, showQr: false };
  const h = s.health as BotReport | null | undefined;
  if (!h) return { level: "down", title: "The bot isn't reporting", detail: `Its task runs, but it hasn't checked in for a few minutes (a new version may still be starting). If it lasts, restart it.${queued}`, showQr: false };
  if (h.status === "open") {
    if ("groupJid" in h && !h.groupJid) return { level: "warn", title: "Connected, but no household group is picked", detail: "Pick the group below: messages to the household can't go out until then.", showQr: false };
    if (stuck) return { level: "warn", title: "Connected, but messages are stuck", detail: `${queue.pending} waiting, the oldest for over ${Math.round(STUCK_MS / 60_000)} minutes. Restart the bot.`, showQr: false };
    return { level: "ok", title: "Connected to WhatsApp", detail: `Janet can send and receive.${queued}`, showQr: false };
  }
  if (h.waitingForScan || h.loggedOut) {
    return { level: "down", title: "WhatsApp needs to be linked again", detail: `Scan the QR below from the bot's phone: WhatsApp → Settings → Linked devices → Link a device.${queued}`, showQr: true };
  }
  return { level: "warn", title: "Connecting to WhatsApp…", detail: `${h.lastDisconnectReason ? `Last disconnect: ${h.lastDisconnectReason}. ` : ""}If this lasts, restart, or link again.${queued}`, showQr: false };
}

// ── Shared by the Settings → WhatsApp card (web components/whatsapp-health.tsx, phone components/WhatsappHealthCard.tsx) ──

/** A queued outbound WhatsApp message, as the card lists it. */
export type QueueRow = { id: string; text: string; kind?: string | null; target?: string | null; createdAt: string; error?: string | null };

export const OUTBOUND_BY_STATUS_QUERY = `query Q($status: HomeOutboundMessageStatus!, $nextToken: String) {
  listHomeOutboundMessageByStatus(status: $status, limit: 1000, nextToken: $nextToken) {
    items { id text kind target createdAt error }
    nextToken
  }
}`;

/** Every queued message in a status, oldest first (raw GraphQL: the model client can't run index queries). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function outboundByStatus(client: { graphql: (args: any) => any }, status: "PENDING" | "FAILED", maxPages = 5): Promise<QueueRow[]> {
  const out: QueueRow[] = [];
  let nextToken: string | null = null;
  let pages = 0;
  do {
    if (++pages > maxPages) break; // a long FAILED history shouldn't keep the card loading
    const res: any = await client.graphql({ query: OUTBOUND_BY_STATUS_QUERY, variables: { status, nextToken } }); // eslint-disable-line @typescript-eslint/no-explicit-any
    const conn = res?.data?.listHomeOutboundMessageByStatus;
    out.push(...(conn?.items ?? []));
    nextToken = conn?.nextToken ?? null;
  } while (nextToken);
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Settles with `fallback` (and names `what` in `late`) when `p` takes longer
 * than `ms`, so one stalled lookup can't keep the health card on "Checking…".
 */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T, what: string, late: string[]): Promise<T> {
  return new Promise<T>((resolve) => {
    const t = setTimeout(() => {
      late.push(what);
      resolve(fallback);
    }, ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      () => (clearTimeout(t), resolve(fallback)),
    );
  });
}

export type BotGroup = { id: string; subject: string };

/** homeBotStatus.groups: AWSJSON, which can arrive as one or more layers of string. */
export function parseBotGroups(raw: unknown): BotGroup[] {
  let v = raw;
  while (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? (v as BotGroup[]) : [];
}

/** "5 min ago", "3 h ago", "2 days ago"; "—" for never. */
export function sinceLabel(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "—";
  const min = Math.round((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(min)) return "—";
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

/** The household group picker: the bot's groups, else just the saved one; and which is picked. */
export function householdGroupChoice(groups: BotGroup[], savedJid: string | null | undefined, reportJid: string | null | undefined): { options: BotGroup[]; selected: string | null } {
  const options = groups.length ? groups : savedJid ? [{ id: savedJid, subject: savedJid }] : [];
  return { options, selected: savedJid || reportJid || null };
}

/** "3 h ago · REMINDER to a person". */
export function failedMessageLabel(m: QueueRow, now = new Date()): string {
  return `${sinceLabel(m.createdAt, now)} · ${m.kind ?? "message"} to ${m.target === "PERSON" ? "a person" : "the group"}`;
}
