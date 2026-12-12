// ops — backs the runOp AppSync mutation: the web and mobile apps' way into
// lib/ops. AppSync has already checked the caller is in home-users.
// See docs/ops-architecture.md.

import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { S3Client } from "@aws-sdk/client-s3";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { env } from "$amplify/env/ops";
import type { Schema } from "../../data/resource";
import { parseOpInput, runOp } from "../../../lib/ops/registry.js";
import { createS3ImageStorage } from "../../../lib/ops/storage.js";
import { createCameraServices } from "../../../lib/camera-services.js";
import type { JanetRetryRequest, OpVia } from "../../../lib/ops/context.js";
import type { ReminderTestRequest } from "../../../lib/reminder-delivery.js";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const storage = createS3ImageStorage(new S3Client({}), process.env.HOME_HUB_BUCKET);

const lambda = new LambdaClient({});
// Forgetting / merging a camera visitor and enrolling one as a person's face
// (no Home Assistant here).
const cameras = createCameraServices({ bucket: process.env.HOME_HUB_BUCKET });

// send_test_reminder: the reminder sweep writes and delivers it in the
// background (Janet writing a summary can take longer than AppSync's 30s).
async function testReminder(test: ReminderTestRequest): Promise<void> {
  const fn = process.env.REMINDER_SWEEP_FUNCTION;
  if (!fn) throw new Error("REMINDER_SWEEP_FUNCTION isn't set");
  const out = await lambda.send(new InvokeCommand({ FunctionName: fn, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ test })) }));
  if (out.StatusCode !== 202) throw new Error(`Couldn't start the test (status ${out.StatusCode})`);
}

// retry_janet_message: the agent runs the stored WhatsApp message again in
// the background, as when the bot hands one over.
async function retryJanetMessage(req: JanetRetryRequest): Promise<void> {
  const fn = process.env.AGENT_FUNCTION;
  if (!fn) throw new Error("AGENT_FUNCTION isn't set");
  const out = await lambda.send(new InvokeCommand({ FunctionName: fn, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ ...req, history: [] })) }));
  if (out.StatusCode !== 202) throw new Error(`Couldn't start Janet (status ${out.StatusCode})`);
}

interface RunOpArgs {
  name: string;
  input?: unknown; // AWSJSON: string or parsed
  via?: string | null;
}

export const handler = async (event: { arguments: RunOpArgs; identity?: { username?: string } | null }): Promise<unknown> => {
  const { name, input, via } = event.arguments;
  // AppSync verified the Cognito login; owner-only data goes to this user only.
  const username = event.identity?.username ?? null;
  const parsed = parseOpInput(input);
  if ("error" in parsed) return parsed;
  // Return the object: AppSync encodes a.json() itself, so a string here
  // would reach the client encoded twice.
  return runOp({ client, storage, testReminder, retryJanetMessage, cameras, actor: { via: via === "mobile" ? ("mobile" as OpVia) : "web", username } }, name, parsed.input);
};
