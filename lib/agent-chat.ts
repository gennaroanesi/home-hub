// Janet's chat (web pages/agent.tsx, phone mobile/app/(tabs)/agent.tsx)
// runs each turn in the background: invokeHomeAgent with conversationId
// returns `pending: true` at once (AppSync gives up after 30s, a long turn
// doesn't), and the agent Lambda writes the reply as a homeAgentMessage row
// in that conversation. The chat waits for that row here.

import { listAllPages } from "./list-all";

export type AgentReplyRow = {
  id: string;
  role?: string | null;
  content: string;
  createdAt: string;
  actionsTaken?: unknown;
  attachments?: unknown;
};

/** The first assistant row in the conversation written after `sinceIso`, if any. */
export function firstReplyAfter<T extends AgentReplyRow>(rows: T[], sinceIso: string): T | null {
  const after = rows.filter((r) => r.role === "assistant" && r.createdAt > sinceIso).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return after[0] ?? null;
}

/** A turn still waiting for its reply: the conversation ends with the person's message, sent a short while ago. */
export function awaitingReply(rows: AgentReplyRow[], nowMs = Date.now(), withinMs = 5 * 60_000): AgentReplyRow | null {
  const last = [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-1)[0];
  if (!last || last.role !== "user") return null;
  return nowMs - Date.parse(last.createdAt) < withinMs ? last : null;
}

/** JSON fields come back as a string or already parsed, depending on the client. */
export function parseJsonField<T>(v: unknown): T | undefined {
  if (v == null) return undefined;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return undefined;
    }
  }
  return v as T;
}

/**
 * Polls the conversation until the reply written after `sinceIso` (the
 * person's message's createdAt) shows up. Null after `timeoutMs` (the
 * agent Lambda's own limit is 5 minutes) or once `cancelled()` says so.
 */
export async function waitForAgentReply<T extends AgentReplyRow>(
  model: any,
  conversationId: string,
  sinceIso: string,
  opts: { timeoutMs?: number; intervalMs?: number; cancelled?: () => boolean } = {},
): Promise<T | null> {
  const timeoutMs = opts.timeoutMs ?? 5.5 * 60_000;
  const intervalMs = opts.intervalMs ?? 2000;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, intervalMs));
    if (opts.cancelled?.()) return null;
    try {
      const rows = await listAllPages<T>(model, { filter: { conversationId: { eq: conversationId }, role: { eq: "assistant" } } });
      const reply = firstReplyAfter(rows, sinceIso);
      if (reply) return reply;
    } catch {
      // A failed poll (network blip): try again next round.
    }
  }
  return null;
}
