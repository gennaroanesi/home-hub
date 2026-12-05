// The zod schemas for reminder options (lib/reminder-options.ts holds the
// rest, zod-free so the phone can use it): save_reminder's input and
// list_reminders' output.

import { z } from "zod/v4";

const weekShape = <T extends z.ZodType>(b: () => T) =>
  z
    .object({
      sendIfReviewed: b().describe("Send even once someone marked the week reviewed (default false: skipped)"),
      paydays: b(),
      payments: b().describe("Scheduled payments: count and total"),
      trips: b(),
      birthdays: b(),
      visits: b().describe("Health visits"),
      tasks: b().describe("Tasks due this week"),
      pets: b(),
      unassigned: b().describe("Family-calendar events with nobody assigned"),
      officeHome: b().describe("Office / home not set"),
      care: b().describe("Childcare not set, or nobody watching"),
      overdue: b().describe("Overdue tasks"),
      health: b().describe("Care items due (pregnancy / baby timeline)"),
      tripPrep: b(),
    })
    .optional()
    .describe("WEEK_PLAN: what the week message lists (false = left out)");

export const morningSummaryOptionsSchema = z.object({
  sections: z
    .object({
      baby: z.boolean().optional(),
      today: z.boolean().optional(),
      comingUp: z.boolean().optional(),
      home: z.boolean().optional(),
      weather: z.boolean().optional(),
      reminders: z.boolean().optional(),
    })
    .optional()
    .describe("Sections of the message, false = left out; missing = in"),
  money: z
    .object({
      household: z.boolean().optional().describe("The *Money* section in the group message (joint accounts, household budget)"),
      personal: z.boolean().optional().describe("Each adult's private push about their own money, sent only when something needs attention"),
      due: z.boolean().optional().describe("List scheduled payments due today / tomorrow"),
      late: z.boolean().optional().describe("List payments past their date with no transaction seen"),
      lowBalance: z.boolean().optional().describe("Warn when an account will drop under its minimum"),
      lowWithinDays: z.number().int().min(1).max(60).optional().describe("How far ahead to look for a dip (default 14 days)"),
      hotLines: z.boolean().optional().describe("Monthly budget lines over, or near their amount early in the month"),
      hotShare: z.number().min(0.5).max(1).optional().describe("Share of a line's amount that counts as running hot (default 0.9)"),
    })
    .partial()
    .optional(),
  week: weekShape(() => z.boolean().nullable().optional()),
});


export const reminderOptionsSchema = morningSummaryOptionsSchema.extend({ week: weekShape(() => z.boolean().optional()) });

const nb = () => z.boolean().nullable().optional();
/** save_reminder's `options`: like the stored shape, but only what to change; null = back to the default. */
export const reminderOptionsPatchSchema = z.object({
  sections: z
    .object({ baby: nb(), today: nb(), comingUp: nb(), home: nb(), weather: nb(), reminders: nb() })
    .optional()
    .describe("Sections of the morning message: false = leave out, true / null = include"),
  money: z
    .object({
      household: nb().describe("The *Money* section in the group message (joint accounts, household budget)"),
      personal: nb().describe("Each adult's private push about their own money, sent only when something needs attention"),
      due: nb().describe("Scheduled payments due today / tomorrow"),
      late: nb().describe("Payments past their date with no transaction seen"),
      lowBalance: nb().describe("Warn when an account will drop under its minimum"),
      lowWithinDays: z.number().int().min(1).max(60).nullable().optional().describe("How far ahead to look for a dip (default 14 days)"),
      hotLines: nb().describe("Monthly budget lines over, or near their amount early in the month"),
      hotShare: z.number().min(0.5).max(1).nullable().optional().describe("Share of a line's amount that counts as running hot (default 0.9)"),
    })
    .optional(),
  week: weekShape(() => z.boolean().nullable().optional()),
});

