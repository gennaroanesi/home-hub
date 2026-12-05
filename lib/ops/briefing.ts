// The money heads-up as a read op: a reminder's section (a block,
// lib/reminder-blocks.ts; the morning summary, each adult's private
// heads-up) and Janet in chat both read it.

import { z } from "zod/v4";
import { getHouseholdTimezone } from "../household-settings";
import { ymdInTimezone } from "../pregnancy";
import { HOUSEHOLD } from "../finance/ledger";
import { moneyBrief, moneyBriefLines, needsAttention, type SummaryLike } from "../finance/money-brief";
import type { OpContext } from "./context";
import { defineOp } from "./define";
import { getFinanceSummary } from "./finance";

/* eslint-disable @typescript-eslint/no-explicit-any */

export const getMoneyBrief = defineOp({
  name: "get_money_brief",
  domain: "finance",
  access: "read",
  description:
    "The money heads-up for one budget (the household's joint accounts and budget by default, or a person's own): scheduled payments due today / tomorrow, payments past their date with no transaction seen, the first point an account dips under its minimum, and monthly budget lines over or running hot. `lines` are written out with exact figures, ready to send as they are; `needsAttention` is true when there's a dip, a hot line or a late payment out. Answers 'anything I need to know about money?'.",
  input: z.object({
    ledger: z.string().optional().describe("'household' (default), 'me' (the caller), a person's name or id"),
    due: z.boolean().optional().describe("Payments due today / tomorrow (default true)"),
    late: z.boolean().optional().describe("Payments past their date with none seen (default true)"),
    lowBalance: z.boolean().optional().describe("Balance dips under a minimum (default true)"),
    lowWithinDays: z.number().int().min(1).max(60).optional().describe("How far ahead to look for a dip (default 14)"),
    hotLines: z.boolean().optional().describe("Budget lines over or running hot (default true)"),
    hotShare: z.number().min(0.5).max(1).optional().describe("Share of a line that counts as running hot early in the month (default 0.9)"),
  }),
  output: z.object({
    ledger: z.string(),
    needsAttention: z.boolean(),
    lines: z.array(z.string()),
    text: z.string().describe("The lines joined, '' when there's nothing to say"),
  }),
  async run(ctx: OpContext, input) {
    const ledger = input.ledger?.trim() || HOUSEHOLD;
    const summary = await getFinanceSummary.run(ctx, getFinanceSummary.input.parse({ ledger, cashFlowOwnOnly: true }));
    const tz = await getHouseholdTimezone(ctx.client);
    const today = ymdInTimezone(tz);
    const brief = moneyBrief(summary as unknown as SummaryLike, today, input);
    const lines = moneyBriefLines(brief, today);
    return { ledger: (summary as any).ledgerName ?? ledger, needsAttention: needsAttention(brief), lines, text: lines.join("\n") };
  },
});

export const briefingOps = [getMoneyBrief] as const;
