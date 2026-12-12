// The message log (lib/janet-log.ts): what happened to each WhatsApp message
// sent to Janet, and running one again when she never answered.

import { z } from "zod/v4";
import { listAllPages } from "../list-all";
import { STATE_LABEL, messageText, messageVerdict, messageVisibleTo, type MessageState } from "../janet-log";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";
import { actorPerson, loadPeople } from "./tasks";

/* eslint-disable @typescript-eslint/no-explicit-any */

const SHOW = ["all", "problems", "for_janet", "ignored"] as const;

async function loadReplies(ctx: OpContext, ids: string[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  for (let i = 0; i < ids.length; i += 20) {
    await Promise.all(
      ids.slice(i, i + 20).map(async (id) => {
        const { data } = await ctx.client.models.homeOutboundMessage.get({ id });
        if (data) out.set(id, data);
      }),
    );
  }
  return out;
}

async function me(ctx: OpContext): Promise<string | null> {
  return actorPerson(ctx, await loadPeople(ctx))?.id ?? null;
}

const listJanetMessages = defineOp({
  name: "list_janet_messages",
  domain: "assistant",
  access: "read",
  description:
    "The message log: WhatsApp messages sent to Janet and what happened to each, newest first: who and where (direct or the family group), the text, and its state: IGNORED (the bot didn't hand it to her, with why, e.g. a group message without an @mention), QUEUED, NOT_PICKED_UP (handed over but she never started), WORKING, STOPPED (she started and never finished: timed out or crashed), FAILED (with the error), ANSWERED (reply being sent), NOT_DELIVERED, DELIVERED; with seconds waiting, working and sending, and the start of her reply. Use it when someone asks why Janet didn't answer. A direct message is shown only to its sender, never in a group chat. retry_janet_message runs one again.",
  input: z.object({
    days: z.number().int().min(1).max(90).optional().describe("How many days back; default 7"),
    show: z.enum(SHOW).optional().describe("all (default), problems (never answered or not delivered), for_janet (everything but ignored), ignored"),
    limit: z.number().int().min(1).max(500).optional().describe("Most messages to return; default 200"),
  }),
  output: z.object({
    since: z.string(),
    counts: z.record(z.string(), z.number()).describe("Messages per state in the period (all of them, before show)"),
    messages: z.array(
      z.object({
        id: z.string(),
        at: z.string(),
        from: z.string(),
        where: z.enum(["direct", "group"]),
        text: z.string(),
        state: z.string(),
        label: z.string(),
        why: z.string().nullable(),
        waitSeconds: z.number().nullable(),
        turnSeconds: z.number().nullable(),
        sendSeconds: z.number().nullable(),
        retryable: z.boolean(),
        retryCount: z.number(),
        reply: z.string().nullable(),
      }),
    ),
  }),
  async run(ctx, input) {
    const since = new Date(Date.now() - (input.days ?? 7) * 86_400_000).toISOString();
    const personId = await me(ctx);
    const rows = (await listAllPages<any>(ctx.client.models.homeInboundMessage, { filter: { createdAt: { ge: since } } }))
      .filter((r) => (r.createdAt ?? "") >= since && messageVisibleTo(r, personId, ctx.actor.groupChat))
      .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
    const replies = await loadReplies(ctx, [...new Set(rows.map((r) => r.outboundMessageId).filter(Boolean))] as string[]);
    const counts: Record<string, number> = {};
    const all = rows.map((r) => {
      const reply = r.outboundMessageId ? (replies.get(r.outboundMessageId) ?? null) : null;
      const v = messageVerdict(r, reply);
      counts[v.state] = (counts[v.state] ?? 0) + 1;
      return {
        id: r.id,
        at: r.createdAt,
        from: r.senderName ?? "Someone",
        where: (r.channel === "WA_DM" ? "direct" : "group") as "direct" | "group",
        text: messageText(r.text, r.senderName).slice(0, 1000),
        state: v.state,
        label: STATE_LABEL[v.state],
        why: v.why,
        waitSeconds: v.waitSeconds,
        turnSeconds: v.turnSeconds,
        sendSeconds: v.sendSeconds,
        retryable: v.retryable,
        retryCount: r.retryCount ?? 0,
        reply: reply?.text ? String(reply.text).slice(0, 400) : null,
      };
    });
    const show = input.show ?? "all";
    const problems: MessageState[] = ["NOT_PICKED_UP", "STOPPED", "FAILED", "NOT_DELIVERED"];
    const keep = all.filter((m) =>
      show === "all" ? true : show === "problems" ? problems.includes(m.state as MessageState) : show === "ignored" ? m.state === "IGNORED" : m.state !== "IGNORED",
    );
    return { since, counts, messages: keep.slice(0, input.limit ?? 200) };
  },
});

const retryJanetMessage = defineOp({
  name: "retry_janet_message",
  domain: "assistant",
  access: "write",
  description:
    "Runs a WhatsApp message from the message log (list_janet_messages) through Janet again, when she never answered it (NOT_PICKED_UP, STOPPED, FAILED) or it was a group message without an @mention: she answers in the same chat as if it had just been sent (without the chat's earlier messages). Only the sender can retry a direct message.",
  input: z.object({ id: z.string().describe("The message's id from list_janet_messages") }),
  output: z.object({ started: z.boolean(), id: z.string() }),
  async run(ctx, input) {
    if (!ctx.retryJanetMessage) throw new OpError("Messages can't be run again from here.");
    const { data: row } = await ctx.client.models.homeInboundMessage.get({ id: input.id });
    if (!row || !messageVisibleTo(row, await me(ctx), ctx.actor.groupChat)) throw new OpError("No such message in the log.");
    const reply = row.outboundMessageId ? (await ctx.client.models.homeOutboundMessage.get({ id: row.outboundMessageId })).data : null;
    const v = messageVerdict(row, reply);
    if (!v.retryable) throw new OpError(`Only a message Janet never answered can be run again (this one: ${STATE_LABEL[v.state]}).`);
    const isDm = row.channel === "WA_DM";
    if (isDm && !row.senderPersonId) throw new OpError("This direct message has no known sender to answer.");
    // The bot's text starts "Name: " so Janet knows who's talking; an ignored
    // group message was logged without it.
    const text = row.status === "IGNORED" && row.senderName && !String(row.text ?? "").startsWith(`${row.senderName}: `) ? `${row.senderName}: ${row.text ?? ""}` : row.text;
    await ctx.client.models.homeInboundMessage.update({
      id: row.id,
      status: "PENDING",
      text,
      error: null,
      ignoredReason: null,
      processingStartedAt: null,
      respondedAt: null,
      outboundMessageId: null,
      retryCount: (row.retryCount ?? 0) + 1,
      retriedAt: new Date().toISOString(),
    });
    try {
      await ctx.retryJanetMessage({
        inboundMessageId: row.id,
        sender: row.senderName ?? "someone",
        chatContext: { channel: isDm ? "WA_DM" : "WA_GROUP", chatJid: row.chatJid },
        replyTarget: isDm ? { target: "PERSON", personId: row.senderPersonId } : { target: "GROUP", groupJid: row.chatJid },
      });
    } catch (e) {
      const error = `Couldn't start Janet again: ${e instanceof Error ? e.message : String(e)}`;
      await ctx.client.models.homeInboundMessage.update({ id: row.id, status: "FAILED", error });
      throw new OpError(error);
    }
    return { started: true, id: row.id };
  },
});

export const janetLogOps = [listJanetMessages, retryJanetMessage] as const;
