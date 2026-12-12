import { readFileSync } from "fs";
import { resolve } from "path";

// Load .env.local for secrets not in the shell environment
try {
  const envFile = readFileSync(resolve(__dirname, "../.env.local"), "utf-8");
  for (const line of envFile.split("\n")) {
    const match = line.match(/^([^#=]+)=(.*)$/);
    if (match && !process.env[match[1].trim()]) {
      process.env[match[1].trim()] = match[2].trim();
    }
  }
} catch {}

import { defineBackend } from "@aws-amplify/backend";
import { Policy, PolicyStatement, Effect } from "aws-cdk-lib/aws-iam";
import { CfnOutput, Duration, RemovalPolicy, Stack, Tags, Token } from "aws-cdk-lib";
import {
  CfnFunction,
  Function as LambdaFunction,
  StartingPosition,
  FilterCriteria,
  FilterRule,
} from "aws-cdk-lib/aws-lambda";
import { DynamoEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import {
  AwsCustomResource,
  AwsCustomResourcePolicy,
  PhysicalResourceId,
} from "aws-cdk-lib/custom-resources";
import * as sns from "aws-cdk-lib/aws-sns";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as iam from "aws-cdk-lib/aws-iam";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as codebuild from "aws-cdk-lib/aws-codebuild";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as s3n from "aws-cdk-lib/aws-s3-notifications";
import * as ssm from "aws-cdk-lib/aws-ssm";

import { auth } from "./auth/resource";
import { data } from "./data/resource";
import { homeAgent } from "./functions/agent/resource";
import { homeScheduler } from "./functions/scheduler/resource";
import { recurringTasks } from "./functions/recurring-tasks/resource";
import { faceDetector } from "./functions/face-detector/resource";
import { retroactiveFaceMatch } from "./functions/retroactive-face-match/resource";
import { hassSync } from "./functions/hass-sync/resource";
import { reminderSweep } from "./functions/reminder-sweep/resource";
import { icsSync } from "./functions/ics-sync/resource";
import { calendarPush } from "./functions/calendar-push/resource";
import { setPersonGroups } from "./functions/set-person-groups/resource";
import { mergePeople } from "./functions/merge-people/resource";
import { taskOccurrenceAction } from "./functions/task-occurrence-action/resource";
import { wardrobeSuggest } from "./functions/wardrobe-suggest/resource";
import { wardrobeTryOn } from "./functions/wardrobe-try-on/resource";
import { ops } from "./functions/ops/resource";
import { financeSync } from "./functions/finance-sync/resource";
import { SIMPLEFIN_CONNECTIONS } from "../lib/finance/simplefin-connections";
import { paycheckProcessor } from "./functions/paycheck-processor/resource";
import { invoiceProcessor } from "./functions/invoice-processor/resource";

const backend = defineBackend({
  auth,
  data,
  homeAgent,
  homeScheduler,
  recurringTasks,
  faceDetector,
  retroactiveFaceMatch,
  hassSync,
  reminderSweep,
  icsSync,
  calendarPush,
  setPersonGroups,
  mergePeople,
  taskOccurrenceAction,
  wardrobeSuggest,
  wardrobeTryOn,
  ops,
  financeSync,
  paycheckProcessor,
  invoiceProcessor,
});

Tags.of(backend.stack).add("app", "home-hub");

// Lambda descriptions
const lambdaDescriptions: Record<string, string> = {
  homeAgent: "Home Hub — Anthropic agent (tasks, bills, calendar)",
  homeScheduler: "Home Hub — EventBridge reminder notifications (SNS)",
  recurringTasks: "Home Hub — Daily recurring task sweep",
  faceDetector: "Home Hub — Rekognition face detection on new photos (DDB stream)",
  retroactiveFaceMatch: "Home Hub — Bulk-assign existing unmatched faces after new enrollment (AppSync mutation)",
  hassSync: "Home Hub — Home Assistant device state sync (scheduled + on-demand)",
  reminderSweep: "Home Hub — Every-5-minute reminder sweep (WhatsApp, push, email)",
  icsSync: "Home Hub — Every-minute calendar feed sync (ICS subscriptions, two-way CalDAV pull)",
  calendarPush: "Home Hub — Calendar event changes → two-way CalDAV calendars (DDB stream)",
  setPersonGroups: "Home Hub — Admin mutation: sync homePerson.groups + Cognito groups",
  mergePeople: "Home Hub — Admin mutation: rewrite personId references and delete source",
  taskOccurrenceAction: "Home Hub — Recurring task occurrence: complete/skip/uncomplete (AppSync mutation)",
  wardrobeSuggest: "Home Hub — Outfit suggester for the wardrobe (AppSync mutation, Anthropic)",
  ops: "Home Hub — runOp mutation: runs lib/ops operations for web and mobile",
  financeSync: "Home Hub — SimpleFIN sync for household finance accounts (scheduled 3×/day + syncFinance mutation)",
  paycheckProcessor: "Home Hub — Emailed / uploaded paystubs → paycheck review inbox (Claude extraction)",
  invoiceProcessor: "Home Hub — Emailed / uploaded invoices → homeInvoice (Claude extraction, auto-link)",
};

for (const [key, desc] of Object.entries(lambdaDescriptions)) {
  const fn = (backend as any)[key]?.resources?.lambda;
  if (fn) {
    const cfnFn = (fn as LambdaFunction).node.defaultChild as CfnFunction;
    if (cfnFn) cfnFn.description = desc;
  }
}

// ── Data stack reference ────────────────────────────────────────────────────

const dataStack = Stack.of(backend.data.resources.tables["homeTask"]);

// The data stack's own template (every model's nested-stack resource, the
// resolvers' wiring, the Lambdas placed in it) is ~850 KB of CloudFormation's
// 1 MB limit when indented. Write it without indentation (~half the size).
// Only this stack: the context flag would also rewrite the ~96 model stacks'
// templates, putting each one in the next deploy's change set (see
// CLAUDE.md, "Deploy limit"). Amplify builds the stack, so the constructor
// prop isn't ours to pass; this is the field it sets, read at synth time.
// tests/amplify-synth.test.ts fails if a library update stops honoring it.
(backend.data.stack as unknown as { _suppressTemplateIndentation: boolean })._suppressTemplateIndentation = true;

// ── Agent Lambda — Anthropic API + DynamoDB + Scheduler ─────────────────────

// EventBridge Scheduler role for the home-scheduler lambda (SNS SMS). Kept
// for any one-off schedules in the "home-hub" group made by older agent code;
// nothing creates new ones. The lambda sits in the scheduler stack, so the
// role names it by pattern, not by reference: the data stack must take no
// parameters from another stack that changes (a change there would pull every
// model stack into the change set, over CloudFormation's 2,500-resource
// limit; CLAUDE.md "Deploy limit").
new iam.Role(dataStack, "homeSchedulerEventBridgeRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
  inlinePolicies: {
    invokeLambda: new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["lambda:InvokeFunction"],
          resources: [`arn:aws:lambda:${dataStack.region}:${dataStack.account}:function:*-homeschedulerlambda*`],
        }),
      ],
    }),
  },
});

// Env vars for agent lambda
// (Data access via Amplify data client; no DDB policies needed)
const agentLambda = backend.homeAgent.resources.lambda as LambdaFunction;
// The web / phone chat runs a turn in the background by invoking the agent
// itself asynchronously (AppSync's 30s limit). A separate policy, not the
// role's default one, so the function doesn't depend on its own ARN; and in
// the function's own stack (dataStack is homeTask's nested stack, which the
// agent depends on: a policy there pointing back at the agent is a cycle).
backend.homeAgent.resources.lambda.role?.attachInlinePolicy(
  new Policy(Stack.of(backend.homeAgent.resources.lambda), "homeAgentSelfInvokePolicy", {
    statements: [new PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [agentLambda.functionArn] })],
  }),
);
agentLambda.addEnvironment("ANTHROPIC_API_KEY", process.env.ANTHROPIC_API_KEY ?? "");
// Bucket holding user-uploaded image attachments under home/agent-uploads/.
// The agent handler downloads each key passed in via invokeHomeAgent's
// imageS3Keys argument and forwards it to Claude as an image block.
const HOME_HUB_BUCKET = process.env.HOME_HUB_BUCKET ?? "";
if (!HOME_HUB_BUCKET) {
  throw new Error("HOME_HUB_BUCKET env var must be set (the S3 bucket holding home/* prefixes)");
}
agentLambda.addEnvironment("HOME_HUB_BUCKET", HOME_HUB_BUCKET);
agentLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["s3:GetObject"],
    resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/agent-uploads/*`],
  })
);

// Agent Lambda reads document files from S3 for Duo-verified
// downloads (wave 2) and signed-URL generation.
agentLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["s3:GetObject"],
    resources: [
      `arn:aws:s3:::${HOME_HUB_BUCKET}/home/documents/*`,
      // Lab reports uploaded for readLabReport (and any attachment Janet is asked to read).
      `arn:aws:s3:::${HOME_HUB_BUCKET}/home/attachments/*`,
    ],
  })
);

// Phase 4 (async messaging): agent reads WA-inbound attachments from
// home/messages/* — images and PDFs the user sent along with the
// message, stored by the bot before it invokes the Lambda.
agentLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["s3:GetObject"],
    resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/messages/*`],
  })
);

// add_inventory_photo stores images sent via URL / base64 (API, chat)
// under home/inventory/ — the same prefix the web uploader uses — and
// checks (HeadObject → GetObject permission) images API clients uploaded
// there through a presigned URL. save_wardrobe_item does the same for
// wardrobe photos under home/wardrobe/, copying API uploads over, and
// save_contact for contact pictures under home/people/.
agentLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["s3:PutObject", "s3:GetObject"],
    resources: [
      `arn:aws:s3:::${HOME_HUB_BUCKET}/home/inventory/*`,
      `arn:aws:s3:::${HOME_HUB_BUCKET}/home/wardrobe/*`,
      `arn:aws:s3:::${HOME_HUB_BUCKET}/home/people/*`,
    ],
  })
);

// Agent Lambda reads the Duo Auth API integration key/secret from
// Secrets Manager for wave 2's Duo Push flow. The -* suffix matches
// the 6-char random version suffix Secrets Manager appends to every
// secret ARN, so the policy keeps working across rotations.
agentLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["secretsmanager:GetSecretValue"],
    resources: [
      "arn:aws:secretsmanager:us-east-1:*:secret:home-hub/duo-auth-api-*",
    ],
  })
);
agentLambda.addEnvironment("DUO_SECRET_NAME", "home-hub/duo-auth-api");
// Each device's enforced sensitivity tier (lib/device-tiers-server.ts), for
// control_device; only the web's Duo-approved route writes it.
agentLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["secretsmanager:GetSecretValue"],
    resources: ["arn:aws:secretsmanager:us-east-1:*:secret:home-hub/device-tiers-*"],
  })
);
// Force CDK to redeploy — TEMPLATE enum stuck after failed builds
agentLambda.addEnvironment("SCHEMA_VERSION", "2026-04-12");

// v2 device control: the agent calls Home Assistant to execute service
// actions (lock/unlock, thermostat, covers, etc.). hass-sync uses
// Amplify `secret()` for these, but the agent Lambda takes them as
// plain env vars (same pattern as ANTHROPIC_API_KEY) because adding
// `secret()` to the agent's resource.ts would require a different
// import path. Values come from .env.local / the Amplify build env.
agentLambda.addEnvironment("HASS_BASE_URL", process.env.HASS_BASE_URL ?? "");
agentLambda.addEnvironment("HASS_TOKEN", process.env.HASS_TOKEN ?? "");
// UniFi Protect's config entry in HA for camera frames from the recording; looked up when unset.
if (process.env.HASS_PROTECT_NVR_ID) agentLambda.addEnvironment("HASS_PROTECT_NVR_ID", process.env.HASS_PROTECT_NVR_ID);

// ── SNS topic for notifications ─────────────────────────────────────────────
// Topic lives in the scheduler stack (same as the lambda that publishes to it)
// to avoid a cross-stack circular dependency with the data stack.

const schedulerStack = Stack.of(backend.homeScheduler.resources.lambda);
const homeNotificationsTopic = new sns.Topic(schedulerStack, "homeNotificationsTopic", {
  displayName: "Home Hub Notifications",
});

const schedulerLambda = backend.homeScheduler.resources.lambda as LambdaFunction;
schedulerLambda.addEnvironment("HOME_NOTIFICATIONS_TOPIC_ARN", homeNotificationsTopic.topicArn);
homeNotificationsTopic.grantPublish(backend.homeScheduler.resources.lambda);

// ── Recurring tasks — daily sweep ───────────────────────────────────────────
// Data access via Amplify data client; no DDB env vars or policies needed.
// recurring-tasks, reminder-sweep, ics-sync and hass-sync sit in the data
// stack (resourceGroupName "data"). In a stack of their own, the data stack
// took their ARNs / roles as parameters (allow.resource, handlers, invoke
// policies), and any change to them pulled every model stack into the
// change set, over CloudFormation's 2,500-resource limit (CLAUDE.md "Deploy
// limit"). Their schedules and schedule roles go with them.

const recurringStack = Stack.of(backend.recurringTasks.resources.lambda);
const recurringLambda = backend.recurringTasks.resources.lambda as LambdaFunction;

const recurringScheduleRole = new iam.Role(recurringStack, "recurringTasksSchedulerRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
  inlinePolicies: {
    invokeLambda: new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["lambda:InvokeFunction"],
          resources: [recurringLambda.functionArn],
        }),
      ],
    }),
  },
});

// Run daily at 6am UTC
new scheduler.CfnSchedule(recurringStack, "recurringTasksDailySchedule", {
  scheduleExpression: "cron(0 6 * * ? *)",
  flexibleTimeWindow: { mode: "OFF" },
  target: {
    arn: recurringLambda.functionArn,
    roleArn: recurringScheduleRole.roleArn,
  },
});

// ── Wardrobe suggester ─────────────────────────────────────────────────────
// Same plain-env-var pattern as the agent for the Anthropic key.
const wardrobeSuggestLambda = backend.wardrobeSuggest.resources.lambda as LambdaFunction;
wardrobeSuggestLambda.addEnvironment("ANTHROPIC_API_KEY", process.env.ANTHROPIC_API_KEY ?? "");
// plan_trip_looks (Janet, the API, hh) starts the trip planner from the
// agent Lambda with an async invoke. Both sit in the data stack, so this
// reference stays inside one stack.
agentLambda.addEnvironment("WARDROBE_SUGGEST_FUNCTION", wardrobeSuggestLambda.functionName);
wardrobeSuggestLambda.grantInvoke(agentLambda);

const wardrobeTryOnLambda = backend.wardrobeTryOn.resources.lambda as LambdaFunction;
wardrobeTryOnLambda.addEnvironment("OPENAI_API_KEY", process.env.OPENAI_API_KEY ?? "");
wardrobeTryOnLambda.addEnvironment("WARDROBE_TRY_ON_MODEL", process.env.WARDROBE_TRY_ON_MODEL ?? "gpt-image-2.5-sunburst");
wardrobeTryOnLambda.addEnvironment("HOME_HUB_BUCKET", HOME_HUB_BUCKET);
// Name/ARN patterns, not construct references: this Lambda sits in the data
// stack as an AppSync handler, so pointing its policy at its own functionArn
// or at the model table's nested-stack outputs creates a CloudFormation
// cycle (FunctionDirectiveStack → lambda → policy → …). The table name
// follows Amplify's `<model>-<apiId>-NONE` convention; the function's own
// name comes from AWS_LAMBDA_FUNCTION_NAME at runtime.
const tryOnStack = Stack.of(wardrobeTryOnLambda);
const tryOnApiId = backend.data.resources.graphqlApi.apiId;
wardrobeTryOnLambda.addEnvironment("TRY_ON_TABLE", `homeWardrobeTryOn-${tryOnApiId}-NONE`);
wardrobeTryOnLambda.addToRolePolicy(new PolicyStatement({
  actions: [
    "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem",
    "dynamodb:Query", "dynamodb:Scan", "dynamodb:BatchGetItem", "dynamodb:BatchWriteItem",
  ],
  resources: [
    `arn:aws:dynamodb:${tryOnStack.region}:${tryOnStack.account}:table/homeWardrobeTryOn-${tryOnApiId}-NONE`,
    `arn:aws:dynamodb:${tryOnStack.region}:${tryOnStack.account}:table/homeWardrobeTryOn-${tryOnApiId}-NONE/index/*`,
  ],
}));
wardrobeTryOnLambda.addToRolePolicy(new PolicyStatement({
  actions: ["lambda:InvokeFunction"],
  resources: [`arn:aws:lambda:${tryOnStack.region}:${tryOnStack.account}:function:*wardrobetryon*`],
}));
wardrobeTryOnLambda.addToRolePolicy(new PolicyStatement({
  actions: ["s3:GetObject", "s3:PutObject"],
  resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/wardrobe/*`],
}));

// Shared deletes (lib/ops/deletes.ts) remove a document's, attachment's or
// photo's own file. Ops run in both the ops and the agent Lambda.
const DELETABLE_FILES = ["home/documents/*", "home/attachments/*", "home/photos/*", "home/wardrobe/*", "home/cameras/*"].map((p) => `arn:aws:s3:::${HOME_HUB_BUCKET}/${p}`);
agentLambda.addToRolePolicy(new PolicyStatement({ actions: ["s3:DeleteObject"], resources: DELETABLE_FILES }));

// ── Operations (runOp) ─────────────────────────────────────────────────────
// lib/ops for web and mobile. Saves wardrobe and contact photos fetched from
// a URL and copies API uploads out of home/inventory/ (string ARNs only: this
// Lambda is an AppSync handler in the data stack, see the cycle note above).
const opsLambda = backend.ops.resources.lambda as LambdaFunction;
opsLambda.addEnvironment("HOME_HUB_BUCKET", HOME_HUB_BUCKET);
opsLambda.addToRolePolicy(new PolicyStatement({
  actions: ["s3:GetObject", "s3:PutObject"],
  resources: [
    `arn:aws:s3:::${HOME_HUB_BUCKET}/home/wardrobe/*`,
    `arn:aws:s3:::${HOME_HUB_BUCKET}/home/people/*`,
    `arn:aws:s3:::${HOME_HUB_BUCKET}/home/inventory/*`,
  ],
}));
opsLambda.addToRolePolicy(new PolicyStatement({ actions: ["s3:DeleteObject"], resources: DELETABLE_FILES }));

// ── Finance sync — SimpleFIN, 3×/day ─────────────────────────────────────
// Pulls the mapped household accounts (homeFinanceAccount.simplefinAccountId)
// from SimpleFIN, classifies and reconciles transactions, links them to
// scheduled transactions and upserts today's balance snapshots.
//
// One SimpleFIN connection per person (lib/finance/simplefin-connections.ts),
// each an access URL in Secrets Manager that the Lambda reads at run time, so
// a connection whose secret isn't there yet reports that instead of failing
// the deploy. Gennaro's is the token gennaroanesi.com stores (same account).
// Every token can see that person's own accounts too, so the Lambda only
// requests mapped ids (lib/finance/simplefin.ts enforces it).
// SimpleFIN Bridge rate-limits per token; gennaroanesi.com also pulls 3×/day
// on Gennaro's, so these runs sit 30 min after its ~4/12/19h Chicago runs.

const financeSyncLambda = backend.financeSync.resources.lambda as LambdaFunction;
const financeSyncStack = Stack.of(financeSyncLambda);
for (const conn of SIMPLEFIN_CONNECTIONS) {
  secretsmanager.Secret.fromSecretNameV2(financeSyncStack, `SimplefinSecret-${conn.key}`, conn.secretName).grantRead(financeSyncLambda);
}
financeSyncLambda.addEnvironment("ANTHROPIC_API_KEY", process.env.ANTHROPIC_API_KEY ?? "");
// Market values for assets (lib/finance/asset-values.ts): RentCast for the
// house, MarketCheck for a car. Same pattern as ANTHROPIC_API_KEY: from
// .env.local for the sandbox, the Amplify Hosting build env for prod.
financeSyncLambda.addEnvironment("RENTCAST_API_KEY", process.env.RENTCAST_API_KEY ?? "");
financeSyncLambda.addEnvironment("MARKETCHECK_API_KEY", process.env.MARKETCHECK_API_KEY ?? "");
// "Sync now" starts the run as an async invoke of itself (a run can outlast
// AppSync's 30s). String ARN, not functionArn: a self-reference would cycle.
financeSyncLambda.addToRolePolicy(new PolicyStatement({
  actions: ["lambda:InvokeFunction"],
  resources: [`arn:aws:lambda:${financeSyncStack.region}:${financeSyncStack.account}:function:*financesynclambda*`],
}));

const financeSyncScheduleRole = new iam.Role(financeSyncStack, "financeSyncSchedulerRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
  inlinePolicies: {
    invokeLambda: new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["lambda:InvokeFunction"],
          resources: [financeSyncLambda.functionArn],
        }),
      ],
    }),
  },
});

new scheduler.CfnSchedule(financeSyncStack, "financeSyncSchedule", {
  scheduleExpression: "cron(30 4,12,19 * * ? *)",
  scheduleExpressionTimezone: "America/Chicago",
  flexibleTimeWindow: { mode: "OFF" },
  target: {
    arn: financeSyncLambda.functionArn,
    roleArn: financeSyncScheduleRole.roleArn,
    input: JSON.stringify({ source: "aws.events", "detail-type": "Scheduled Event" }),
  },
});

// ── Finance inbound email: paychecks@ / invoices@import.cristinegennaro.com ─
// SES (receipt rules in the account's single ACTIVE rule set, created by
// scripts/setup-finance-inbound-email.sh) stores each message in this bucket
// under paychecks/ or invoices/; the object-created notification invokes the
// matching processor. Raw mail expires after 90 days; the processors keep
// the PDFs (and an invoice's .eml) under home/finance/ in HOME_HUB_BUCKET.
// Only allowed senders are processed (FINANCE_INBOUND_ALLOWED_SENDERS,
// comma-separated, from .env.local / Amplify Hosting env vars).

const paycheckLambda = backend.paycheckProcessor.resources.lambda as LambdaFunction;
const invoiceLambda = backend.invoiceProcessor.resources.lambda as LambdaFunction;
const inboundStack = Stack.of(paycheckLambda);

const financeInboundBucket = new s3.Bucket(inboundStack, "FinanceInboundMailBucket", {
  encryption: s3.BucketEncryption.S3_MANAGED,
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  enforceSSL: true,
  lifecycleRules: [{ expiration: Duration.days(90) }],
  removalPolicy: RemovalPolicy.RETAIN,
});
// SES may write only the two prefixes, and only on behalf of this account.
financeInboundBucket.addToResourcePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    principals: [new iam.ServicePrincipal("ses.amazonaws.com")],
    actions: ["s3:PutObject"],
    resources: [financeInboundBucket.arnForObjects("paychecks/*"), financeInboundBucket.arnForObjects("invoices/*")],
    conditions: { StringEquals: { "aws:SourceAccount": inboundStack.account } },
  }),
);
financeInboundBucket.addEventNotification(s3.EventType.OBJECT_CREATED, new s3n.LambdaDestination(paycheckLambda), { prefix: "paychecks/" });
financeInboundBucket.addEventNotification(s3.EventType.OBJECT_CREATED, new s3n.LambdaDestination(invoiceLambda), { prefix: "invoices/" });

const FINANCE_ALLOWED_SENDERS = process.env.FINANCE_INBOUND_ALLOWED_SENDERS ?? "";
for (const [fn, kind, outPrefix] of [
  [paycheckLambda, "paychecks", "home/finance/paychecks/*"],
  [invoiceLambda, "invoices", "home/finance/invoices/*"],
] as const) {
  financeInboundBucket.grantRead(fn, `${kind}/*`);
  fn.addEnvironment("HOME_HUB_BUCKET", HOME_HUB_BUCKET);
  fn.addEnvironment("ANTHROPIC_API_KEY", process.env.ANTHROPIC_API_KEY ?? "");
  fn.addEnvironment("FINANCE_INBOUND_ALLOWED_SENDERS", FINANCE_ALLOWED_SENDERS);
  fn.addToRolePolicy(
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ["s3:GetObject", "s3:PutObject"],
      resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/${outPrefix}`, `arn:aws:s3:::${HOME_HUB_BUCKET}/home/finance/staging/*`],
    }),
  );
}

new CfnOutput(inboundStack, "FinanceInboundMailBucketName", {
  value: financeInboundBucket.bucketName,
  description: "SES receipt rules for paychecks@/invoices@import.cristinegennaro.com write here (scripts/setup-finance-inbound-email.sh)",
});

// ── Reminder sweep — every 5 min ───────────────────────────────────────────
// Fires due reminders (lib/reminders.ts): time-based and before each trip /
// flight / hotel; composes the message (text, built-in or Janet) and sends
// it by WhatsApp (outbound queue), push and email (SES).
//
// 5-min granularity is plenty for medication / supplement reminders —
// nobody suffers from a 3-minute-late pain med reminder — and keeps
// invocation count manageable (~288/day).

const reminderSweepLambda = backend.reminderSweep.resources.lambda as LambdaFunction;
reminderSweepLambda.addEnvironment("ANTHROPIC_API_KEY", process.env.ANTHROPIC_API_KEY ?? "");
// Reminders with a prompt or sections (lib/reminder-blocks.ts; the morning
// summary and the week plan among them) are written by the agent's
// composeReminder. Email goes out through SES as Janet.
// The sweep finds the agent through its name published in SSM under a fixed
// path (from when the two sat in different stacks), and the invoke grant.
const agentStack = Stack.of(agentLambda);
const agentParamName = `/home-hub/${backend.stack.stackName}/agent-function`;
if (Token.isUnresolved(agentParamName)) throw new Error("agent SSM parameter name must be literal");
new ssm.StringParameter(agentStack, "AgentFunctionNameParam", { parameterName: agentParamName, stringValue: agentLambda.functionName });
new Policy(agentStack, "ReminderSweepInvokeAgent", {
  roles: [reminderSweepLambda.role!],
  statements: [new PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [agentLambda.functionArn] })],
});
reminderSweepLambda.addEnvironment("AGENT_FUNCTION_PARAM", agentParamName);
// Test sends (send_test_reminder, web / phone through the ops Lambda, Janet
// and the API through the agent) start the sweep asynchronously with a
// `test` event (all three in the data stack).
// retry_janet_message from the web / phone (ops Lambda) runs a WhatsApp
// message through the agent asynchronously (same stack).
opsLambda.addEnvironment("AGENT_FUNCTION", agentLambda.functionName);
opsLambda.addToRolePolicy(new PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [agentLambda.functionArn] }));
for (const fn of [opsLambda, agentLambda]) {
  fn.addEnvironment("REMINDER_SWEEP_FUNCTION", reminderSweepLambda.functionName);
  fn.addToRolePolicy(new PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [reminderSweepLambda.functionArn] }));
}
reminderSweepLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["ssm:GetParameter"],
    resources: [`arn:aws:ssm:${Stack.of(reminderSweepLambda).region}:${Stack.of(reminderSweepLambda).account}:parameter${agentParamName}`],
  }),
);
reminderSweepLambda.addEnvironment("REMINDER_EMAIL_FROM", process.env.REMINDER_EMAIL_FROM ?? "Janet <janet@cristinegennaro.com>");
reminderSweepLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["ses:SendEmail", "ses:SendRawEmail"],
    resources: ["*"],
    conditions: { StringLike: { "ses:FromAddress": "janet@cristinegennaro.com" } },
  }),
);

const reminderSweepScheduleRole = new iam.Role(recurringStack, "reminderSweepSchedulerRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
  inlinePolicies: {
    invokeLambda: new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["lambda:InvokeFunction"],
          resources: [reminderSweepLambda.functionArn],
        }),
      ],
    }),
  },
});

new scheduler.CfnSchedule(recurringStack, "reminderSweepSchedule", {
  scheduleExpression: "rate(5 minutes)",
  flexibleTimeWindow: { mode: "OFF" },
  target: {
    arn: reminderSweepLambda.functionArn,
    roleArn: reminderSweepScheduleRole.roleArn,
  },
});

// ── Calendar feed sync — every minute ─────────────────────────────────────
// Pulls each active homeCalendarFeed into homeCalendarEvent keyed on
// (feedId, externalUid): read-only ICS feeds (pullIcsFeed) and two-way
// CalDAV calendars (pullCaldavFeed). Most runs only check whether a feed
// changed (its file + renames, or the calendar's ctag) and stop; every 15
// minutes each feed is read in full. Events that disappear from a feed are
// removed here too, cascading any linked reminders.

const icsSyncLambda = backend.icsSync.resources.lambda as LambdaFunction;

const icsSyncScheduleRole = new iam.Role(recurringStack, "icsSyncSchedulerRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
  inlinePolicies: {
    invokeLambda: new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["lambda:InvokeFunction"],
          resources: [icsSyncLambda.functionArn],
        }),
      ],
    }),
  },
});

new scheduler.CfnSchedule(recurringStack, "icsSyncSchedule", {
  scheduleExpression: "rate(1 minute)",
  flexibleTimeWindow: { mode: "OFF" },
  target: {
    arn: icsSyncLambda.functionArn,
    roleArn: icsSyncScheduleRole.roleArn,
    // No re-runs of a run that timed out: the next minute's run does it, and a
    // retry would overlap it (see ics-sync's timeout).
    retryPolicy: { maximumRetryAttempts: 0 },
  },
});
icsSyncLambda.configureAsyncInvoke({ retryAttempts: 0 });

// ── Two-way calendars (CalDAV) ─────────────────────────────────────────────
// A feed with caldavUrl (the iCloud family calendar) is read over CalDAV by
// ics-sync, and every homeCalendarEvent change goes back to it through
// calendar-push on the table's stream (lib/calendar-sync.ts). Both sign in
// with the Apple ID + app-specific password in home-hub/icloud-caldav
// (scripts/setup-icloud-caldav.ts); until it exists, only read-only feeds
// sync and the push does nothing.

const calendarPushLambda = backend.calendarPush.resources.lambda as LambdaFunction;
for (const fn of [icsSyncLambda, calendarPushLambda]) {
  fn.addToRolePolicy(
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ["secretsmanager:GetSecretValue"],
      resources: ["arn:aws:secretsmanager:us-east-1:*:secret:home-hub/icloud-caldav-*"],
    })
  );
}
calendarPushLambda.addEventSource(
  new DynamoEventSource(backend.data.resources.tables["homeCalendarEvent"], {
    startingPosition: StartingPosition.LATEST,
    batchSize: 10,
    maxBatchingWindow: Duration.seconds(1),
    retryAttempts: 2,
  })
);

// ── setPersonGroups — admin mutation, Cognito IDP access ──────────────────
// Receives { personId, groups: string[] } from /admin/people, diffs
// against live Cognito state, and adds/removes groups via the
// AdminAddUserToGroup / AdminRemoveUserFromGroup APIs. The user pool
// id is plumbed through as an env var so the handler doesn't have to
// hard-code or look it up.

const userPool = backend.auth.resources.userPool;

// Usage events expire a year after they're logged (homeUsageEvent.expiresAt).
backend.data.resources.cfnResources.amplifyDynamoDbTables["homeUsageEvent"].timeToLiveAttribute = {
  attributeName: "expiresAt",
  enabled: true,
};
// Trail points expire after their owner's trail length (homeLocationPoint.expiresAt).
backend.data.resources.cfnResources.amplifyDynamoDbTables["homeLocationPoint"].timeToLiveAttribute = {
  attributeName: "expiresAt",
  enabled: true,
};
// Messages to Janet (the message log) expire after 90 days (homeInboundMessage.expiresAt).
backend.data.resources.cfnResources.amplifyDynamoDbTables["homeInboundMessage"].timeToLiveAttribute = {
  attributeName: "expiresAt",
  enabled: true,
};
// Location report logs expire after 30 days (homeLocationLog.expiresAt).
backend.data.resources.cfnResources.amplifyDynamoDbTables["homeLocationLog"].timeToLiveAttribute = {
  attributeName: "expiresAt",
  enabled: true,
};
// Place visits expire 30 days after they happen (homeLocationEvent.expiresAt).
backend.data.resources.cfnResources.amplifyDynamoDbTables["homeLocationEvent"].timeToLiveAttribute = {
  attributeName: "expiresAt",
  enabled: true,
};

// Disable Cognito self-signup. Accounts are created admin-only via
// scripts/create-user.mjs (which calls AdminCreateUser). Without this,
// anyone on the internet could sign up against the public hosted UI;
// they wouldn't land in home-users automatically, but the account would
// still exist and consume a MAU.
backend.auth.resources.cfnResources.cfnUserPool.adminCreateUserConfig = {
  allowAdminCreateUserOnly: true,
};

const setPersonGroupsLambda =
  backend.setPersonGroups.resources.lambda as LambdaFunction;
setPersonGroupsLambda.addEnvironment("USER_POOL_ID", userPool.userPoolId);
setPersonGroupsLambda.addToRolePolicy(
  new iam.PolicyStatement({
    effect: Effect.ALLOW,
    actions: [
      "cognito-idp:AdminAddUserToGroup",
      "cognito-idp:AdminRemoveUserFromGroup",
      "cognito-idp:AdminListGroupsForUser",
      // invitePerson (same Lambda)
      "cognito-idp:AdminCreateUser",
      "cognito-idp:AdminGetUser",
    ],
    resources: [userPool.userPoolArn],
  })
);

// ── Face detection — Rekognition + DDB stream ───────────────────────────────
// New homePhoto rows trigger the face-detector lambda, which calls
// IndexFaces + SearchFaces against a shared Rekognition collection and
// writes one homePhotoFace row per detected face. See the handler for
// the full pipeline. The collection itself is created (and torn down)
// via an AwsCustomResource because CDK has no L2 for Rekognition.

const REKOGNITION_COLLECTION_ID = "home-hub-faces";

const faceDetectorLambda = backend.faceDetector.resources.lambda as LambdaFunction;
const faceDetectorStack = Stack.of(faceDetectorLambda);

// Rekognition collection — created once on stack create and kept (never
// deleted with the stack). The collection holds enrolled face vectors (one per
// homePersonFace row); the face-detector lambda also writes temporary
// faces to it during processing and cleans them up afterwards.
new AwsCustomResource(faceDetectorStack, "homeHubFaceCollection", {
  onCreate: {
    service: "Rekognition",
    action: "createCollection",
    parameters: { CollectionId: REKOGNITION_COLLECTION_ID },
    physicalResourceId: PhysicalResourceId.of(REKOGNITION_COLLECTION_ID),
    // ResourceAlreadyExistsException is fine — the collection survived
    // a previous stack delete or was created out-of-band. Treat as
    // success so the deploy doesn't roll back.
    ignoreErrorCodesMatching: "ResourceAlreadyExistsException",
  },
  // No onDelete: the collection outlives the stack. Deleting it with the
  // resource lost every enrolled face once (recreated empty 2026-10-26;
  // rebuild_face_collection put them back), and a stack move deletes it.
  policy: AwsCustomResourcePolicy.fromStatements([
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ["rekognition:CreateCollection", "rekognition:DeleteCollection"],
      resources: ["*"],
    }),
  ]),
});

// Lambda needs IndexFaces / SearchFaces / DeleteFaces on the collection,
// plus GetObject on the photos S3 prefix so Rekognition can fetch images
// via the S3Object input.
faceDetectorLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: [
      "rekognition:IndexFaces",
      "rekognition:SearchFaces",
      "rekognition:SearchFacesByImage",
      "rekognition:DeleteFaces",
      "rekognition:DetectFaces",
    ],
    // Rekognition collection ARN format
    resources: [
      `arn:aws:rekognition:${faceDetectorStack.region}:${faceDetectorStack.account}:collection/${REKOGNITION_COLLECTION_ID}`,
    ],
  })
);
faceDetectorLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["s3:GetObject"],
    resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/photos/*`],
  })
);

faceDetectorLambda.addEnvironment("REKOGNITION_COLLECTION_ID", REKOGNITION_COLLECTION_ID);
faceDetectorLambda.addEnvironment("HOME_HUB_BUCKET", HOME_HUB_BUCKET);

// Wire the homePhoto DynamoDB stream to the lambda. Amplify Gen 2 enables
// streams on every model table by default (they power AppSync's
// subscription invalidation), so we can attach an event source directly.
// Filter to INSERT events only — we don't want to re-process on every
// photo edit.
const photoTable = backend.data.resources.tables["homePhoto"];

faceDetectorLambda.addEventSource(
  new DynamoEventSource(photoTable, {
    startingPosition: StartingPosition.LATEST,
    batchSize: 5,
    retryAttempts: 2,
    filters: [FilterCriteria.filter({ eventName: FilterRule.isEqual("INSERT") })],
  })
);

// Retroactive face match lambda — called from /admin/faces via the
// retroactiveFaceMatch custom mutation. Runs SearchFaces against each
// enrolled face for a person and bulk-assigns any matching unmatched
// homePhotoFace rows. Only needs SearchFaces on the same collection;
// all reads/writes to homePersonFace and homePhotoFace go through the
// Amplify Data client (authorized via allow.resource in data/resource.ts).
const retroFaceLambda = backend.retroactiveFaceMatch.resources.lambda as LambdaFunction;
retroFaceLambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["rekognition:SearchFaces"],
    resources: [
      `arn:aws:rekognition:${faceDetectorStack.region}:${faceDetectorStack.account}:collection/${REKOGNITION_COLLECTION_ID}`,
    ],
  })
);
retroFaceLambda.addEnvironment("REKOGNITION_COLLECTION_ID", REKOGNITION_COLLECTION_ID);

// ── Doorbell / camera events (lib/ops/cameras.ts, docs/cameras.md) ─────────
// Home Assistant calls record_camera_event through the external API, which
// runs in the agent Lambda: it fetches the camera's frame from Home
// Assistant, stores it under home/cameras/, searches the household's
// enrolled faces (read-only on the photos collection) and keeps visitors'
// faces in a collection of their own, so strangers never mix with photos.
// The ops Lambda (web / phone) only forgets visitors and deletes events.
// String ARNs: both Lambdas are in the data stack (see the cycle note).
const VISITOR_COLLECTION_ID = "home-hub-visitors";
new AwsCustomResource(faceDetectorStack, "homeHubVisitorCollection", {
  onCreate: {
    service: "Rekognition",
    action: "createCollection",
    parameters: { CollectionId: VISITOR_COLLECTION_ID },
    physicalResourceId: PhysicalResourceId.of(VISITOR_COLLECTION_ID),
    ignoreErrorCodesMatching: "ResourceAlreadyExistsException",
  },
  // No onDelete, like the photos collection: the faces outlive the stack.
  policy: AwsCustomResourcePolicy.fromStatements([
    new PolicyStatement({ effect: Effect.ALLOW, actions: ["rekognition:CreateCollection", "rekognition:DeleteCollection"], resources: ["*"] }),
  ]),
});
const cameraStack = Stack.of(agentLambda);
const collectionArn = (id: string) => `arn:aws:rekognition:${cameraStack.region}:${cameraStack.account}:collection/${id}`;
agentLambda.addToRolePolicy(new PolicyStatement({ actions: ["rekognition:SearchFacesByImage"], resources: [collectionArn(REKOGNITION_COLLECTION_ID)] }));
// Checking Unifi's detection against the picture (DetectLabels works on no collection).
agentLambda.addToRolePolicy(new PolicyStatement({ actions: ["rekognition:DetectLabels", "rekognition:DetectProtectiveEquipment"], resources: ["*"] }));
agentLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["rekognition:SearchFacesByImage", "rekognition:IndexFaces", "rekognition:DeleteFaces"],
    resources: [collectionArn(VISITOR_COLLECTION_ID)],
  }),
);
agentLambda.addToRolePolicy(new PolicyStatement({ actions: ["s3:PutObject", "s3:GetObject"], resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/cameras/*`] }));
opsLambda.addToRolePolicy(new PolicyStatement({ actions: ["rekognition:DeleteFaces"], resources: [collectionArn(VISITOR_COLLECTION_ID)] }));
// A visitor who is someone we know (camera_visitor_is_person) gets enrolled
// from their snapshots; rebuild_face_collection (agent) indexes photos again.
for (const fn of [agentLambda, opsLambda]) {
  fn.addToRolePolicy(
    new PolicyStatement({ actions: ["rekognition:IndexFaces", "rekognition:DeleteFaces", "rekognition:ListFaces"], resources: [collectionArn(REKOGNITION_COLLECTION_ID)] }),
  );
}
agentLambda.addToRolePolicy(new PolicyStatement({ actions: ["s3:GetObject"], resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/photos/*`] }));
opsLambda.addToRolePolicy(new PolicyStatement({ actions: ["s3:PutObject", "s3:GetObject"], resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/cameras/*`] }));

// ── WhatsApp bot — ECS Fargate + Baileys ────────────────────────────────────

// Detect sandbox via the CDK context that Amplify Gen 2 passes. The entire
// bot stack (VPC, ECS, ECR, CodeBuild) is skipped in sandbox because:
//   1. AWS accounts default to 5 VPCs per region — each sandbox iteration
//      creates a new one, quickly hitting the ceiling with CREATE_FAILED
//      "maximum number of VPCs has been reached".
//   2. The sandbox is a dev environment for iterating on the frontend and
//      data layer; there's no value in running a WhatsApp bot there.
//   3. The bot is strictly a prod-branch concern.
const isSandbox =
  backend.stack.node.tryGetContext("amplify-backend-type") === "sandbox";

if (!isSandbox) {
const botStack = backend.createStack("whatsappBot");

const botVpc = new ec2.Vpc(botStack, "whatsappBotVpc", {
  maxAzs: 2,
  natGateways: 0,
  subnetConfiguration: [
    { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
  ],
});

const botSg = new ec2.SecurityGroup(botStack, "whatsappBotSg", {
  vpc: botVpc,
  allowAllOutbound: true,
});
botSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(8080), "QR pairing");

const botCluster = new ecs.Cluster(botStack, "whatsappBotCluster", {
  vpc: botVpc,
});

const botTaskDef = new ecs.FargateTaskDefinition(botStack, "whatsappBotTask", {
  cpu: 256,
  memoryLimitMiB: 512,
});

const botRepo = new ecr.Repository(botStack, "whatsappBotRepo", {
  emptyOnDelete: true,
  removalPolicy: RemovalPolicy.DESTROY,
});

botTaskDef.addContainer("bot", {
  image: ecs.ContainerImage.fromEcrRepository(botRepo, "latest"),
  logging: ecs.LogDrivers.awsLogs({ streamPrefix: "whatsapp-bot" }),
  portMappings: [{ containerPort: 8080 }],
  environment: {
    // AppSync's GraphQL hostname is NOT derived from the apiId — it's a
    // separate opaque identifier. Amplify Gen 2 types `resources.graphqlApi`
    // as an imported IGraphqlApi (no graphqlUrl exposed), but the real L1
    // CfnGraphQLApi is accessible at `resources.cfnResources.cfnGraphqlApi`.
    // This is the canonical path — Amplify's own factory.js uses it when
    // building the amplify_outputs GraphQL endpoint.
    APPSYNC_ENDPOINT: backend.data.resources.cfnResources.cfnGraphqlApi.attrGraphQlUrl,
    S3_BUCKET: HOME_HUB_BUCKET,
    S3_AUTH_PREFIX: "whatsapp-bot/auth",
    // Agent Lambda ARN — the bot invokes it asynchronously (InvocationType:
    // "Event") after writing the inbound message to DynamoDB. Direct invoke
    // sidesteps AppSync's 30s resolver timeout, which was killing Duo
    // approval flows and long tool-chain responses.
    AGENT_LAMBDA_ARN: agentLambda.functionArn,
    // Required: the household WhatsApp group JID. Set via .env.local /
    // the shell env. The bot uses this for both inbound mention filtering
    // (only mentions in this group are processed) and outbound delivery
    // (composer queues GROUP-targeted messages without a groupJid override
    // and the bot resolves them via this env var).
    WHATSAPP_GROUP_JID: process.env.WHATSAPP_GROUP_JID ?? "",
    QR_ACCESS_TOKEN: process.env.QR_ACCESS_TOKEN ?? "",
    AWS_REGION: "us-east-1",
    // Bucket the bot writes agent image uploads to (phase 3). The agent
    // Lambda reads from the same home/agent-uploads/ prefix on the other
    // side of the pipeline.
    HOME_HUB_BUCKET,
  },
});

botTaskDef.taskRole.addToPrincipalPolicy(new PolicyStatement({
  effect: Effect.ALLOW,
  actions: ["appsync:GraphQL"],
  resources: [`${backend.data.resources.graphqlApi.arn}/*`],
}));

botTaskDef.taskRole.addToPrincipalPolicy(new PolicyStatement({
  effect: Effect.ALLOW,
  actions: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
  resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/whatsapp-bot/*`],
}));

// Phase 3: WA bot forwards user-sent images to the agent by uploading them
// to the same home/agent-uploads/ prefix the web UI uploader uses. The
// agent Lambda (read-only on this prefix) picks them up via imageS3Keys.
// PutObject only — the bot never reads or deletes from this prefix.
botTaskDef.taskRole.addToPrincipalPolicy(new PolicyStatement({
  effect: Effect.ALLOW,
  actions: ["s3:PutObject"],
  resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/agent-uploads/*`],
}));

// Phase 4: async message pipeline. Bot writes inbound messages +
// attachments to DynamoDB (via AppSync — already permitted above), then
// invokes the agent Lambda directly with InvocationType="Event". No
// return value needed; the agent writes its response back to the
// outbound message queue which the bot's 5s poller consumes.
botTaskDef.taskRole.addToPrincipalPolicy(new PolicyStatement({
  effect: Effect.ALLOW,
  actions: ["lambda:InvokeFunction"],
  resources: [agentLambda.functionArn],
}));

// Inbound message attachments (images, PDFs, future media) are written
// by the bot to home/messages/inbound/{uuid}.{ext}. The agent Lambda
// reads them via the home/* GetObject grant it already has.
botTaskDef.taskRole.addToPrincipalPolicy(new PolicyStatement({
  effect: Effect.ALLOW,
  actions: ["s3:PutObject"],
  resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/home/messages/*`],
}));

// ListBucket is required so GetObject on a missing key returns 404 instead of 403
// (without it, S3 masks key existence). Scoped to the whatsapp-bot/ prefix.
botTaskDef.taskRole.addToPrincipalPolicy(new PolicyStatement({
  effect: Effect.ALLOW,
  actions: ["s3:ListBucket"],
  resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}`],
  conditions: {
    StringLike: { "s3:prefix": ["whatsapp-bot/*"] },
  },
}));

const botService = new ecs.FargateService(botStack, "whatsappBotService", {
  cluster: botCluster,
  taskDefinition: botTaskDef,
  // Was 0 during initial bootstrap (before the first valid image existed
  // in ECR — with a broken image the service would crash-loop). Now that
  // CodeBuild produces working images, we want the bot running. Leaving
  // this at 0 silently reconciles the service back to zero on every
  // Amplify deploy, which is how we discovered that phase 3 wasn't live —
  // the service had no running tasks at all, not a wedged container.
  desiredCount: 1,
  assignPublicIp: true,
  securityGroups: [botSg],
  vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
  // Stop the old task before starting the new one. Baileys can only have a
  // single linked-device session per WhatsApp account, so the default ECS
  // rolling deploy (overlapping old + new) makes both tasks fight, kicks
  // each other off WA, and crashes them. minHealthyPercent=0 lets ECS take
  // the service to zero during deploys; the brief downtime is acceptable
  // because the daily summary / reminder queue is durable in DynamoDB and
  // gets delivered as soon as the new task connects.
  //
  // AZ rebalancing must be DISABLED because ECS rejects maxHealthyPercent
  // ≤ 100 when rebalancing is enabled. We're a single-task bot and the
  // cluster spans 2 AZs already; if an AZ goes down ECS just starts the
  // replacement task in the surviving AZ. We don't need active rebalancing.
  minHealthyPercent: 0,
  maxHealthyPercent: 100,
  availabilityZoneRebalancing: ecs.AvailabilityZoneRebalancing.DISABLED,
});

// ── WA bot image build pipeline ─────────────────────────────────────────────
// Amplify Hosting's build environment has no Docker daemon and no ECR
// permissions, so it can't build the bot image directly. Instead, the
// Amplify postBuild step uploads a tar of whatsapp-bot/ to S3 and starts
// this CodeBuild project, which has Docker available and the right IAM.
// CodeBuild builds the image, pushes to ECR, force-redeploys the service,
// and writes a homeOutboundMessage row so the bot delivers a deploy result
// notification to the household WA group via the existing outbound poller.

const BUILD_ARTIFACTS_PREFIX = "whatsapp-bot/build";
// ITable.tableName is the resolved physical name (a CFN token at synth time
// that resolves at deploy). The Amplify-managed table is created in the
// data nested stack and exposed via `resources.tables[modelName]`.
const OUTBOUND_TABLE_NAME = backend.data.resources.tables["homeOutboundMessage"].tableName;

// No `projectName` override — CodeBuild project names are globally unique
// per account-region, and hardcoding one collides between the main branch
// and any active `npx ampx sandbox` deploy. Let CDK auto-generate based on
// the construct path. The Amplify build script discovers the actual name
// via the whatsappBotBuildProjectName CFN output below.
const botBuildProject = new codebuild.Project(botStack, "whatsappBotImageBuild", {
  description: "Build and push the home-hub WhatsApp bot Docker image",
  // NO_SOURCE — the Amplify postBuild step passes the S3 path of the
  // tarred bot source via BOT_SRC_S3_URI as an env var override.
  source: codebuild.Source.s3({
    bucket: s3.Bucket.fromBucketName(botStack, "BotBuildSrcBucket", HOME_HUB_BUCKET),
    path: `${BUILD_ARTIFACTS_PREFIX}/placeholder.tar.gz`,
  }),
  environment: {
    buildImage: codebuild.LinuxBuildImage.STANDARD_7_0,
    privileged: true, // required for docker buildx
    computeType: codebuild.ComputeType.SMALL,
  },
  timeout: Duration.minutes(15),
  environmentVariables: {
    ECR_URI: { value: botRepo.repositoryUri },
    AWS_DEFAULT_REGION: { value: botStack.region },
    CLUSTER_ARN: { value: botCluster.clusterArn },
    SERVICE_NAME: { value: botService.serviceName },
    OUTBOUND_TABLE: { value: OUTBOUND_TABLE_NAME },
    GROUP_JID: { value: process.env.WHATSAPP_GROUP_JID ?? "" },
    // COMMIT_SHA is overridden per-build by the Amplify postBuild step.
    COMMIT_SHA: { value: "unknown" },
  },
  buildSpec: codebuild.BuildSpec.fromObject({
    version: "0.2",
    phases: {
      // CodeBuild runs each `commands` list item as a SEPARATE script.sh —
      // env vars set in one item don't survive to the next, multi-line
      // shell constructs (if/then/fi, heredocs) across items break, and the
      // shell is /bin/sh (dash) not bash. So each phase's logic is one
      // multi-line list item that the buildspec writes verbatim to a single
      // script.sh and runs end-to-end.
      pre_build: {
        commands: [
          [
            'set -e',
            'echo "Building bot image for commit ${COMMIT_SHA}"',
            'echo "CODEBUILD_SRC_DIR=${CODEBUILD_SRC_DIR}"',
            'pwd && ls -la',
            // CodeBuild's S3 source auto-extracts ZIP archives but NOT
            // tar.gz — the tarball lands in CODEBUILD_SRC_DIR as a raw
            // file. Extract it in place so `docker build .` finds the
            // Dockerfile. The Amplify postBuild tars with `-C whatsapp-bot`
            // so the archive contains Dockerfile/package.json/src at root.
            'tar -xzf whatsapp-bot-*.tar.gz',
            'ls -la',
            'aws ecr get-login-password --region "${AWS_DEFAULT_REGION}" | docker login --username AWS --password-stdin "$(echo "${ECR_URI}" | cut -d/ -f1)"',
          ].join("\n"),
        ],
      },
      build: {
        commands: [
          [
            'set -e',
            // Use plain `docker build` instead of `docker buildx build`.
            // STANDARD_7_0 is already linux/amd64 so we don't need cross-
            // arch, and plain build avoids buildx-init weirdness (the
            // earlier buildx run produced "transferring dockerfile: 2B"
            // followed by "open Dockerfile: no such file or directory"
            // even though the file was sitting in the working directory).
            'docker build -t "${ECR_URI}:latest" -t "${ECR_URI}:${COMMIT_SHA}" .',
            'docker push "${ECR_URI}:latest"',
            'docker push "${ECR_URI}:${COMMIT_SHA}"',
          ].join("\n"),
        ],
      },
      post_build: {
        // post_build runs even when build failed. Pick success/failure from
        // $CODEBUILD_BUILD_SUCCEEDING, kick ECS on success, queue one
        // homeOutboundMessage row in either case so the bot's outbound
        // poller delivers a status to the household WA group.
        //
        // Deliberately no `set -e` — we want every step to attempt even
        // if a prior one failed, so the notification still fires.
        commands: [
          [
            'SHORT_SHA=$(echo "${COMMIT_SHA}" | cut -c1-7)',
            'NOW=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)',
            'MSG_ID=$(cat /proc/sys/kernel/random/uuid)',
            'if [ "${CODEBUILD_BUILD_SUCCEEDING}" = "1" ]; then',
            '  STATUS_LABEL="✅ deployed"',
            '  aws ecs update-service --cluster "${CLUSTER_ARN}" --service "${SERVICE_NAME}" --force-new-deployment --no-cli-pager > /dev/null || true',
            '  TEXT="🤖 *Bot deploy ${STATUS_LABEL}* — ${SHORT_SHA}"',
            'else',
            '  STATUS_LABEL="❌ failed"',
            '  TEXT="🤖 *Bot deploy ${STATUS_LABEL}* — ${SHORT_SHA} (build ${CODEBUILD_BUILD_ID})"',
            'fi',
            // Build the DDB item via heredoc, not jq — avoids any shell
            // quoting hell. Safe because $TEXT and $GROUP_JID are bot-
            // controlled and won't contain literal " or \. The
            // Amplify-managed table uses partition key `id` and flat DDB
            // attributes — same shape as the daily-summary row.
            'cat > /tmp/item.json <<JSON_EOF',
            '{',
            '  "id": {"S": "${MSG_ID}"},',
            '  "__typename": {"S": "homeOutboundMessage"},',
            '  "channel": {"S": "WHATSAPP"},',
            '  "target": {"S": "GROUP"},',
            '  "groupJid": {"S": "${GROUP_JID}"},',
            '  "text": {"S": "${TEXT}"},',
            '  "status": {"S": "PENDING"},',
            '  "kind": {"S": "deploy_notice"},',
            '  "createdAt": {"S": "${NOW}"},',
            '  "updatedAt": {"S": "${NOW}"}',
            '}',
            'JSON_EOF',
            'aws dynamodb put-item --table-name "${OUTBOUND_TABLE}" --item file:///tmp/item.json --no-cli-pager || true',
            'echo "Queued ${STATUS_LABEL} notice ${MSG_ID}"',
            // Propagate the original build status — return non-zero so the
            // CodeBuild build itself shows FAILED when the build phase failed.
            'if [ "${CODEBUILD_BUILD_SUCCEEDING}" != "1" ]; then exit 1; fi',
          ].join("\n"),
        ],
      },
    },
  }),
});

// IAM for the CodeBuild project. We grant the minimum needed to:
//   - pull the source tar from the build-artifacts S3 prefix
//   - push to the bot's ECR repository
//   - force-redeploy the bot's ECS service
//   - put a row into the homeOutboundMessage table
botBuildProject.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["s3:GetObject", "s3:GetObjectVersion"],
    resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/${BUILD_ARTIFACTS_PREFIX}/*`],
  })
);
botRepo.grantPullPush(botBuildProject);
// ECR auth token is account-wide, not per-repo
botBuildProject.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["ecr:GetAuthorizationToken"],
    resources: ["*"],
  })
);
botBuildProject.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ["ecs:UpdateService", "ecs:DescribeServices"],
    resources: [botService.serviceArn],
  })
);
backend.data.resources.tables["homeOutboundMessage"].grantWriteData(botBuildProject);

// Settings → WhatsApp (pages/api/whatsapp/*): the web server finds the bot's
// task for its health and QR, restarts the service, and on "Link again"
// deletes the saved login. In the bot's own stack: the compute role is
// imported by name, so this adds no cross-stack reference.
if (process.env.HOME_HUB_COMPUTE_ROLE_NAME) {
  const hostingRole = iam.Role.fromRoleName(botStack, "HostingComputeRoleForBot", process.env.HOME_HUB_COMPUTE_ROLE_NAME);
  hostingRole.attachInlinePolicy(
    new Policy(botStack, "hostingComputeWhatsappBotPolicy", {
      statements: [
        new PolicyStatement({ actions: ["ecs:ListTasks"], resources: ["*"], conditions: { ArnEquals: { "ecs:cluster": botCluster.clusterArn } } }),
        new PolicyStatement({ actions: ["ecs:DescribeTasks"], resources: ["*"], conditions: { ArnEquals: { "ecs:cluster": botCluster.clusterArn } } }),
        new PolicyStatement({ actions: ["ecs:DescribeServices", "ecs:UpdateService"], resources: [botService.serviceArn] }),
        new PolicyStatement({ actions: ["s3:DeleteObject"], resources: [`arn:aws:s3:::${HOME_HUB_BUCKET}/whatsapp-bot/auth/creds.json`] }),
      ],
    }),
  );
}

// Outputs on the root stack for the Amplify build phase to build/push Docker
new CfnOutput(backend.stack, "whatsappBotEcrRepoUri", {
  value: botRepo.repositoryUri,
});
new CfnOutput(backend.stack, "whatsappBotClusterArn", {
  value: botCluster.clusterArn,
});
new CfnOutput(backend.stack, "whatsappBotServiceName", {
  value: botService.serviceName,
});
new CfnOutput(backend.stack, "whatsappBotBuildProjectName", {
  value: botBuildProject.projectName,
});
new CfnOutput(backend.stack, "whatsappBotBuildArtifactsPrefix", {
  value: `s3://${HOME_HUB_BUCKET}/${BUILD_ARTIFACTS_PREFIX}`,
});

// ── External API gateway — Next.js SSR → agent Lambda ───────────────────────
// pages/api/v1/* invokes the agent Lambda directly from the Hosting
// compute role, and reads the API clients' secret. That role is managed in the Amplify console (not this
// stack), so we import it by name and attach just the invoke grant.
// The function name is forwarded to the SSR runtime via amplify.yml.
// The policy must live in the agent Lambda's own stack: putting it in
// dataStack (the homeTask nested stack) makes that stack depend on the
// Lambda, which already depends on it → CFN circular dependency.
new CfnOutput(backend.stack, "homeAgentFunctionName", {
  value: agentLambda.functionName,
});
const computeRoleName = process.env.HOME_HUB_COMPUTE_ROLE_NAME;
if (computeRoleName) {
  const agentStack = Stack.of(agentLambda);
  const computeRole = iam.Role.fromRoleName(agentStack, "HostingComputeRole", computeRoleName);
  computeRole.attachInlinePolicy(
    new Policy(agentStack, "hostingComputeInvokeAgentPolicy", {
      statements: [
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["lambda:InvokeFunction"],
          resources: [agentLambda.functionArn],
        }),
        // The API clients' key hashes (lib/api-clients.ts), read per request
        // with a 5-minute cache.
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["secretsmanager:GetSecretValue"],
          resources: ["arn:aws:secretsmanager:us-east-1:*:secret:home-hub/api-clients-*"],
        }),
        // The iCloud login for two-way calendars, saved from the Calendar
        // feeds page (pages/api/calendar/icloud.ts, lib/caldav-secret.ts).
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue", "secretsmanager:CreateSecret"],
          resources: ["arn:aws:secretsmanager:us-east-1:*:secret:home-hub/icloud-caldav-*"],
        }),
        // The phones' Face ID public keys for locks / the garage
        // (lib/device-keys-server.ts), added after a Duo approval.
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue", "secretsmanager:CreateSecret"],
          resources: ["arn:aws:secretsmanager:us-east-1:*:secret:home-hub/device-keys-*"],
        }),
        // Each device's enforced sensitivity tier (lib/device-tiers-server.ts),
        // written by /api/devices/sensitivity after a Duo approval.
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue", "secretsmanager:CreateSecret"],
          resources: ["arn:aws:secretsmanager:us-east-1:*:secret:home-hub/device-tiers-*"],
        }),
      ],
    })
  );
}

} // end if (!isSandbox)
