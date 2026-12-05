// week-review — Sunday 17:00 America/Chicago (EventBridge, amplify/backend.ts).
// Builds the coming week with the same loader get_week_plan uses and queues
// a WhatsApp message to the household group pointing at /week. Skips weeks
// already marked reviewed. Invoke with { "dryRun": true } to only log it.

import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/week-review";
import type { Schema } from "../../data/resource";
import { loadWeekPlan } from "../../../lib/ops/week.js";
import { weekNudgeText } from "../../../lib/week-plan.js";
import { parseReminderOptions, weekOptions } from "../../../lib/reminder-options.js";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();

const APP_URL = process.env.APP_URL ?? "https://home.cristinegennaro.com";

export const handler = async (event: { dryRun?: boolean; weekStart?: string; options?: unknown } = {}) => {
  // The week plan reminder's options (lib/reminder-options.ts).
  const opts = weekOptions(parseReminderOptions(event.options));
  const plan = await loadWeekPlan(client, event.weekStart);
  if (plan.review?.reviewedAt && !opts.sendIfReviewed) {
    console.log(`[week-review] ${plan.weekStart} already reviewed by ${plan.review.reviewedBy ?? "someone"}; no nudge`);
    return { skipped: "reviewed", weekStart: plan.weekStart };
  }
  const text = weekNudgeText(plan, `${APP_URL}/week?week=${plan.weekStart}`, opts);
  console.log(`[week-review] ${plan.weekStart}\n${text}`);
  if (event.dryRun) return { dryRun: true, weekStart: plan.weekStart, text };
  const { data, errors } = await client.models.homeOutboundMessage.create({
    channel: "WHATSAPP",
    target: "GROUP",
    text,
    status: "PENDING",
    kind: "week_review",
  });
  if (errors?.length) throw new Error(errors[0].message);
  return { weekStart: plan.weekStart, messageId: data?.id };
};
