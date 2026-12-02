// What the bot reports about itself: kept here, served on GET /health
// (qr-server.ts), and written to the homeBotStatus row (id "whatsapp") on
// every change and once a minute, so Settings → WhatsApp can show it (and
// the QR) without reaching this container over the network.

import { saveBotStatus } from "./appsync.js";

export type BotStatus = {
  status: string;
  waitingForScan: boolean;
  qr: string | null;
  qrUpdatedAt: string | null;
  loggedOut: boolean;
  startedAt: string;
  connectedAt: string | null;
  disconnectedAt: string | null;
  lastDisconnectReason: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  phoneNumber: string | null;
  groups: { id: string; subject: string }[];
  groupJid: string | null;
};

export const botStatus: BotStatus = {
  status: "starting",
  waitingForScan: false,
  qr: null,
  qrUpdatedAt: null,
  loggedOut: false,
  startedAt: new Date().toISOString(),
  connectedAt: null,
  disconnectedAt: null,
  lastDisconnectReason: null,
  lastInboundAt: null,
  lastOutboundAt: null,
  phoneNumber: null,
  groups: [],
  groupJid: null,
};

let timer: NodeJS.Timeout | null = null;
let heartbeat: NodeJS.Timeout | null = null;

/** Write the row soon (changes in a burst go out together). */
export function publishStatus(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    saveBotStatus({ ...botStatus, heartbeatAt: new Date().toISOString() }).catch((err) => console.error("Couldn't save the bot status", err));
  }, 500);
}

export function startHeartbeat(ms = 60_000): void {
  if (heartbeat) return;
  publishStatus();
  heartbeat = setInterval(publishStatus, ms);
}

export function setStatus(patch: Partial<BotStatus>): void {
  Object.assign(botStatus, patch);
  publishStatus();
}
