// The message log: what happened to each message sent to Janet on WhatsApp
// (homeInboundMessage, written by the bot; homeOutboundMessage for the
// reply), shared by the list_janet_messages op, Settings → WhatsApp →
// Message log on the web (pages/admin/janet-messages.tsx) and the phone
// (mobile/app/(tabs)/more/janet-messages.tsx).

export type InboundRowLite = {
  id: string;
  createdAt?: string | null;
  status?: string | null;
  ignoredReason?: string | null;
  error?: string | null;
  processingStartedAt?: string | null;
  respondedAt?: string | null;
  retryCount?: number | null;
};

export type OutboundRowLite = { status?: string | null; sentAt?: string | null; error?: string | null } | null;

export type MessageState =
  | "IGNORED" // the bot didn't hand it to Janet (reason)
  | "QUEUED" // handed over, Janet hasn't started yet
  | "NOT_PICKED_UP" // handed over, Janet never started
  | "WORKING" // Janet is on it
  | "STOPPED" // Janet started and never finished (timed out / crashed)
  | "FAILED" // Janet hit an error (she said so)
  | "ANSWERED" // reply written, the bot is sending it
  | "NOT_DELIVERED" // reply written, never sent
  | "DELIVERED"; // reply sent on WhatsApp

/** Janet hasn't started within this long: the hand-off failed. */
export const PICKUP_MS = 2 * 60_000;
/** The agent Lambda gives up at 5 minutes; past this a turn has stopped. */
export const TURN_MS = 6 * 60_000;
/** The bot sends replies within seconds while it's online. */
export const DELIVERY_MS = 5 * 60_000;

export const PROBLEM_STATES: MessageState[] = ["NOT_PICKED_UP", "STOPPED", "FAILED", "NOT_DELIVERED"];
/** States retry_janet_message can run again: Janet never answered. */
export const RETRYABLE_STATES: MessageState[] = ["NOT_PICKED_UP", "STOPPED", "FAILED"];

export const STATE_LABEL: Record<MessageState, string> = {
  IGNORED: "Not for Janet",
  QUEUED: "Received",
  NOT_PICKED_UP: "Never picked up",
  WORKING: "Janet is working",
  STOPPED: "Stopped without answering",
  FAILED: "Failed",
  ANSWERED: "Answered, sending",
  NOT_DELIVERED: "Reply not delivered",
  DELIVERED: "Delivered",
};

export type MessageTone = "ok" | "busy" | "muted" | "problem";
export const STATE_TONE: Record<MessageState, MessageTone> = {
  IGNORED: "muted",
  QUEUED: "busy",
  NOT_PICKED_UP: "problem",
  WORKING: "busy",
  STOPPED: "problem",
  FAILED: "problem",
  ANSWERED: "busy",
  NOT_DELIVERED: "problem",
  DELIVERED: "ok",
};

const ms = (iso?: string | null) => (iso ? Date.parse(iso) : NaN);
const secs = (a?: string | null, b?: string | null) => {
  const d = ms(b) - ms(a);
  return Number.isFinite(d) && d >= 0 ? Math.round(d / 1000) : null;
};

export interface MessageVerdict {
  state: MessageState;
  /** Why, in a sentence, for anything but a plain delivery. */
  why: string | null;
  /** Seconds from received to Janet starting, Janet's turn, and the reply going out. */
  waitSeconds: number | null;
  turnSeconds: number | null;
  sendSeconds: number | null;
  retryable: boolean;
}

export function messageVerdict(row: InboundRowLite, reply: OutboundRowLite, now = Date.now()): MessageVerdict {
  const age = (iso?: string | null) => now - ms(iso);
  let state: MessageState;
  let why: string | null = null;
  switch (row.status) {
    case "IGNORED":
      state = "IGNORED";
      why = row.ignoredReason ?? "The bot didn't hand it to Janet";
      break;
    case "PENDING":
      if (age(row.createdAt) < PICKUP_MS) state = "QUEUED";
      else {
        state = "NOT_PICKED_UP";
        why = "The bot handed it over but Janet never started on it (the hand-off was lost).";
      }
      break;
    case "PROCESSING":
      if (age(row.processingStartedAt ?? row.createdAt) < TURN_MS) state = "WORKING";
      else {
        state = "STOPPED";
        why = "Janet started on it but never finished: her turn ran out of time or crashed, so no answer was sent.";
      }
      break;
    case "FAILED":
      state = "FAILED";
      why = row.error ?? "Janet hit an error and said so.";
      break;
    case "RESPONDED":
      if (reply?.status === "SENT") state = "DELIVERED";
      else if (reply?.status === "FAILED") {
        state = "NOT_DELIVERED";
        why = `The reply couldn't be sent: ${reply.error ?? "the bot gave up on it"}.`;
      } else if (!reply) {
        state = "NOT_DELIVERED";
        why = "Janet answered but her reply wasn't saved for the bot.";
      } else if (age(row.respondedAt) < DELIVERY_MS) state = "ANSWERED";
      else {
        state = "NOT_DELIVERED";
        why = "Janet answered but the bot hasn't sent the reply (is it online? Settings → WhatsApp).";
      }
      break;
    default:
      state = "QUEUED";
  }
  return {
    state,
    why,
    waitSeconds: secs(row.createdAt, row.processingStartedAt),
    turnSeconds: secs(row.processingStartedAt, row.respondedAt),
    sendSeconds: secs(row.respondedAt, reply?.sentAt),
    // A group message that only missed its @mention can be sent to Janet too.
    retryable: RETRYABLE_STATES.includes(state) || (state === "IGNORED" && /^Not addressed/.test(row.ignoredReason ?? "")),
  };
}

/** Who may see a message: group messages everyone; a direct message only its sender (never in a group chat). */
export function messageVisibleTo(row: { channel?: string | null; senderPersonId?: string | null }, personId: string | null, groupChat = false): boolean {
  if (row.channel !== "WA_DM") return true;
  if (groupChat) return false;
  return !!personId && row.senderPersonId === personId;
}

/** The text without the bot's "Name: " prefix (it tells Janet who's talking). */
export function messageText(text: string | null | undefined, senderName: string | null | undefined): string {
  const t = text ?? "";
  const prefix = senderName ? `${senderName}: ` : null;
  return prefix && t.startsWith(prefix) ? t.slice(prefix.length) : t;
}
