// Reminder sweep, every 5 minutes (amplify/backend.ts). The rules are in
// lib/reminders.ts; this reads the rows, decides what's due, writes the
// message and delivers it.
//
//  - Time-based reminders fire each occurrence once (lastFiredAt);
//    reminders before each trip / flight / hotel fire once per target
//    (firedFor), to the trip's participants.
//  - The message is the fixed text, a built-in (trip checklist, flight,
//    hotel), or Janet's message from the reminder's sections and prompt (the
//    agent Lambda's composeReminder runs each section's read tool, then
//    writes it; lib/reminder-blocks.ts). The morning summary and the week
//    plan are reminders like that.
//  - Plain-message reminders due together for the same people and channels
//    go out as one message (medications taken at the same time).
//  - Delivery (lib/reminder-delivery.ts): WhatsApp through the outbound
//    queue (the WA bot sends it), Expo push directly, email through SES
//    from Janet.
//
// A test send (send_test_reminder) comes in as a `test` event: written the
// same way, delivered to the audience picked for the test, nothing marked.
//
// Once an hour it also makes sure upcoming trips have their auto
// checklists, and archives the checklists of trips that are over.

import type { Handler } from "aws-lambda";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { env } from "$amplify/env/reminder-sweep";
import type { Schema } from "../../data/resource";
import { archivePastTripChecklists, departureMessage, ensureTripPrep } from "../../../lib/trip-prep.js";
import { getHouseholdTimezone, resolveReminderTimezone } from "../../../lib/household-settings.js";
import { sendExpoPush, type ExpoPushMessage } from "../../../lib/expo-push.js";
import { householdMembers } from "../../../lib/household.js";
import {
  type ReminderTarget,
  type RelativeTo,
  bundleKey,
  bundledText,
  nextFiredFor,
  nextRelativeFire,
  nextTimedFire,
  offsetLabel,
  pickedChannels,
  relativeDue,
  timedDue,
} from "../../../lib/reminders.js";
import { blockOn, parseBlocks } from "../../../lib/reminder-blocks.js";
import { RETIRED_CONTENT_KINDS } from "../../../lib/reminders.js";
import { type DeliveryPerson, type ReminderTestRequest, emailHtml, planDelivery, testMessage } from "../../../lib/reminder-delivery.js";
import { type LegRow, type ReservationRow, type TripRow, flightText, hotelText, reminderTargets } from "../../../lib/reminder-content.js";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const lambda = new LambdaClient({});
const ses = new SESv2Client({});

const APP_URL = process.env.APP_URL ?? "https://home.cristinegennaro.com";
const EMAIL_FROM = process.env.REMINDER_EMAIL_FROM || "Janet <janet@cristinegennaro.com>";

type Reminder = Schema["homeReminder"]["type"];
type Person = Schema["homePerson"]["type"];

/** What a reminder sends: a title (push / email subject), the text, and optionally a shorter push body and a link. */
type Composed = { title: string; text: string; pushText?: string; link?: string | null };

/* eslint-disable @typescript-eslint/no-explicit-any */
async function listAll(model: any, args: Record<string, unknown> = {}): Promise<any[]> {
  const out: any[] = [];
  let nextToken: string | null | undefined;
  do {
    const res = await model.list({ ...args, limit: 1000, nextToken });
    if (res.errors?.length) throw new Error(res.errors[0].message);
    out.push(...(res.data ?? []));
    nextToken = res.nextToken;
  } while (nextToken);
  return out;
}

async function invokeJson<T>(functionName: string | undefined, payload: unknown): Promise<T | null> {
  if (!functionName) {
    console.warn("reminder-sweep: function name missing from env");
    return null;
  }
  const res = await lambda.send(new InvokeCommand({ FunctionName: functionName, Payload: Buffer.from(JSON.stringify(payload)) }));
  if (res.FunctionError) throw new Error(`${functionName}: ${res.FunctionError} ${Buffer.from(res.Payload ?? []).toString()}`);
  return JSON.parse(Buffer.from(res.Payload ?? []).toString() || "null") as T;
}

// The agent's function name is published in SSM (amplify/backend.ts: the
// data stack can't be referenced from this one).
let agentFunction: string | undefined;
async function agentFunctionName(): Promise<string | undefined> {
  if (agentFunction || !process.env.AGENT_FUNCTION_PARAM) return agentFunction;
  const res = await new SSMClient({}).send(new GetParameterCommand({ Name: process.env.AGENT_FUNCTION_PARAM }));
  agentFunction = res.Parameter?.Value;
  return agentFunction;
}

// ── Content ──────────────────────────────────────────────────────────────

type TripData = { trips: TripRow[]; legs: LegRow[]; reservations: ReservationRow[] };

async function checklistText(tripId: string, tripName: string, lead: string | null): Promise<string> {
  const lists = (await listAll(client.models.homeChecklist, { filter: { entityType: { eq: "TRIP" }, entityId: { eq: tripId } } }))
    .filter((l) => l.isArchived !== true)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const withItems = await Promise.all(
    lists.map(async (l) => {
      const items = await listAll(client.models.homeChecklistItem, { filter: { checklistId: { eq: l.id } } });
      return { name: l.name, items: items.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)) };
    }),
  );
  return departureMessage(tripName, withItems, 15, lead);
}

/** The built-in content, or null when there's nothing to send (the week is already reviewed). */
async function builtIn(r: Reminder, target: ReminderTarget | null, data: TripData): Promise<Composed | null | undefined> {
  const trip = target ? data.trips.find((t) => t.id === target.tripId) : undefined;
  const tripLink = target ? `${APP_URL}/trips/${target.tripId}` : null;
  switch (r.contentKind) {
    case "TRIP_CHECKLIST": {
      if (!target) return undefined;
      const text = await checklistText(target.tripId, trip?.name ?? target.label, r.offsetMinutes ? offsetLabel(r.offsetMinutes) : null);
      return { title: `Last look: ${trip?.name ?? target.label}`, text, link: tripLink };
    }
    case "FLIGHT": {
      const leg = target && data.legs.find((l) => `leg:${l.id}` === target.key);
      return leg ? { ...flightText(leg, trip?.name ?? ""), link: tripLink } : undefined;
    }
    case "HOTEL": {
      const res = target && data.reservations.find((x) => `res:${x.id}` === target.key);
      return res ? { ...hotelText(res, trip?.name ?? ""), link: tripLink } : undefined;
    }
    default:
      return undefined;
  }
}

async function compose(r: Reminder, target: ReminderTarget | null, data: TripData, sender: string): Promise<Composed | null> {
  if (r.contentKind && (RETIRED_CONTENT_KINDS as readonly string[]).includes(r.contentKind) && !parseBlocks(r.blocks).length) {
    // The morning summary / week plan became blocks + a prompt: an old row isn't sent until rewritten (scripts/migrate-reminder-blocks.ts).
    console.warn(`reminder-sweep: ${r.id} (${r.name}) still has the retired built-in ${r.contentKind}; not sent`);
    return null;
  }
  const base = r.contentKind ? await builtIn(r, target, data) : undefined;
  if (base === null) return null;
  const message = r.message?.trim() || null;
  const fallbackTitle = target ? `${r.name}: ${target.label}` : r.name;
  const blocks = parseBlocks(r.blocks).filter(blockOn);
  if (r.prompt?.trim() || blocks.length) {
    // Janet writes it: the sections' tools run in the agent, the prompt is the master prompt.
    const context = [
      target ? `This reminder is for ${target.label}, at ${target.at.toISOString()} (${r.offsetMinutes ? `${offsetLabel(r.offsetMinutes)} from now` : "now"}).` : null,
      base?.text ? `Built-in content:\n${base.text}` : null,
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const out = await invokeJson<{ text?: string; push?: string | null; skipped?: boolean }>(await agentFunctionName(), {
        composeReminder: { prompt: r.prompt ?? null, message, blocks, context: context || null, sender, reminderName: r.name },
      });
      if (out?.skipped) {
        console.log(`reminder-sweep: ${r.id} (${r.name}) skipped: nothing worth sending`);
        return null;
      }
      if (out?.text?.trim()) return { title: base?.title ?? fallbackTitle, text: out.text.trim(), pushText: out.push ?? undefined, link: base?.link ?? null };
    } catch (err) {
      console.warn(`reminder-sweep: Janet couldn't write ${r.id}:`, err);
    }
    // Janet failed: send what we have rather than nothing (a sections-only reminder has nothing of its own).
    if (!base && !message) return null;
  }
  if (base) return message ? { ...base, text: `${message}\n\n${base.text}`, pushText: base.pushText ? `${message} ${base.pushText}` : undefined } : base;
  return { title: fallbackTitle, text: message || r.name };
}

// ── Delivery ─────────────────────────────────────────────────────────────

const toDelivery = (p: Person): DeliveryPerson => ({ id: p.id, name: p.name, email: p.email, notifyPush: p.notifyPush, notifyWhatsApp: p.notifyWhatsApp });

async function tokensFor(personIds: string[]): Promise<string[]> {
  const lists = await Promise.all(
    personIds.map(async (id) => (await listAll(client.models.homePushSubscription, { filter: { personId: { eq: id } } })).map((s) => s.expoPushToken).filter(Boolean)),
  );
  return [...new Set(lists.flat() as string[])];
}

/**
 * Send one message. `audience`: who it's for (a person, or the household /
 * a trip's participants). Returns how many deliveries were attempted.
 */
async function deliver(
  reminders: Reminder[],
  audience: { targetKind: "PERSON" | "GROUP"; personId?: string | null; groupJid?: string | null; people: Person[] },
  channels: ReturnType<typeof pickedChannels>,
  msg: Composed,
  allPeople: Person[],
): Promise<void> {
  const plan = planDelivery(audience, channels, audience.people.map(toDelivery), allPeople.map(toDelivery));
  const first = reminders[0];
  if (plan.whatsapp) {
    const { errors } = await client.models.homeOutboundMessage.create({
      channel: "WHATSAPP",
      target: plan.whatsapp.target,
      personId: plan.whatsapp.target === "PERSON" ? plan.whatsapp.personId : null,
      groupJid: plan.whatsapp.target === "GROUP" ? audience.groupJid ?? null : null,
      text: msg.link && !msg.text.includes(msg.link) ? `${msg.text}\n${msg.link}` : msg.text,
      status: "PENDING",
      kind: first.kind ?? "reminder",
      sourceReminderId: first.id,
      sourceReminderItemIds: reminders.length > 1 ? reminders.map((r) => r.id) : null,
    });
    if (errors?.length) throw new Error(`WhatsApp queue: ${errors[0].message}`);
  }
  if (plan.pushPersonIds.length) {
    try {
      const tokens = await tokensFor(plan.pushPersonIds);
      const body = msg.pushText || msg.text;
      const messages: ExpoPushMessage[] = tokens.map((to) => ({ to, title: msg.title, body, data: { kind: first.kind ?? "reminder", reminderId: first.id, url: msg.link ?? undefined } }));
      if (messages.length) {
        const tickets = await sendExpoPush(messages);
        const bad = tickets.filter((t) => t.status === "error").length;
        if (bad) console.warn(`reminder-sweep: ${bad}/${tickets.length} push tickets failed for ${first.id}`);
      }
    } catch (err) {
      console.warn(`reminder-sweep: push failed for ${first.id}:`, err);
    }
  }
  for (const to of plan.emails) {
    try {
      await ses.send(
        new SendEmailCommand({
          FromEmailAddress: EMAIL_FROM,
          Destination: { ToAddresses: [to] },
          Content: {
            Simple: {
              Subject: { Data: msg.title, Charset: "UTF-8" },
              Body: {
                Text: { Data: msg.link ? `${msg.text}\n\n${msg.link}` : msg.text, Charset: "UTF-8" },
                Html: { Data: emailHtml(msg.title, msg.text, msg.link), Charset: "UTF-8" },
              },
            },
          },
        }),
      );
    } catch (err) {
      console.warn(`reminder-sweep: email to ${to} failed for ${first.id}:`, err);
    }
  }
}

/** Who a reminder before a trip / flight / hotel goes to: one participant gets it personally, several share the household channels. */
function relativeAudience(r: Reminder, target: ReminderTarget, household: Person[], people: Person[]) {
  if (r.targetKind === "PERSON") return { targetKind: "PERSON" as const, personId: r.personId, people: household };
  const ids = target.participantIds ?? [];
  if (ids.length === 1) return { targetKind: "PERSON" as const, personId: ids[0], people: household };
  const who = ids.length ? people.filter((p) => ids.includes(p.id)) : household;
  return { targetKind: "GROUP" as const, groupJid: r.groupJid, people: who };
}

// ── Trip upkeep (hourly) ─────────────────────────────────────────────────

async function prepUpcomingTrips(now: Date) {
  const today = now.toISOString().slice(0, 10);
  const horizon = new Date(now.getTime() + 21 * 86400_000).toISOString().slice(0, 10);
  const trips = await listAll(client.models.homeTrip, { filter: { and: [{ endDate: { ge: today } }, { startDate: { le: horizon } }] } });
  for (const t of trips) {
    try {
      const r = await ensureTripPrep(client, t.id, { now });
      if (r.checklistsAdded.length) console.log(`reminder-sweep: trip prep ${t.name}: ${JSON.stringify(r)}`);
    } catch (err) {
      console.warn(`reminder-sweep: trip prep failed for ${t.id}:`, err);
    }
  }
}

async function archiveFinishedTrips(now: Date, householdTz: string) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: householdTz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  try {
    const ids = await archivePastTripChecklists(client, today, now);
    if (ids.length) console.log(`reminder-sweep: archived ${ids.length} checklist(s) of finished trips`);
  } catch (err) {
    console.warn("reminder-sweep: archiving finished trips' checklists failed:", err);
  }
}

async function loadTrips(now: Date): Promise<TripData> {
  // Trips not over yet (a day of slack for timezones), and their legs and hotels.
  const since = new Date(now.getTime() - 86400_000).toISOString().slice(0, 10);
  const trips = (await listAll(client.models.homeTrip)).filter((t) => !t.endDate || t.endDate >= since) as TripRow[];
  const ids = new Set(trips.map((t) => t.id));
  const [legs, reservations] = await Promise.all([listAll(client.models.homeTripLeg), listAll(client.models.homeTripReservation)]);
  return { trips, legs: legs.filter((l) => ids.has(l.tripId)), reservations: reservations.filter((x) => ids.has(x.tripId)) };
}

/** Record a time-based reminder's occurrence as sent; true when that was its last. */
async function markFired(r: Reminder, occurrence: Date, tz: string): Promise<boolean> {
  const next = r.rrule ? nextTimedFire(r, occurrence, tz) : null;
  await client.models.homeReminder.update({
    id: r.id,
    lastFiredAt: occurrence.toISOString(),
    ...(next ? { scheduledAt: next.toISOString() } : { status: "EXPIRED" as const }),
  });
  return !next;
}

// ── Test sends ───────────────────────────────────────────────────────────

/**
 * send_test_reminder: write the reminder now, exactly as it would be written
 * when it fires (unsaved changes from `draft` on top), and send it to the
 * picked audience marked as a test. The reminder itself isn't touched.
 */
async function sendTest(test: ReminderTestRequest, now: Date) {
  const { data: saved, errors } = await client.models.homeReminder.get({ id: test.reminderId });
  if (errors?.length || !saved) throw new Error(`No reminder ${test.reminderId}`);
  const d = test.draft ?? {};
  const r = {
    ...saved,
    ...("prompt" in d ? { prompt: d.prompt ?? null } : {}),
    ...("message" in d ? { message: d.message ?? null } : {}),
    ...("blocks" in d ? { blocks: JSON.stringify(parseBlocks(d.blocks)) } : {}),
  } as Reminder;
  const people = (await listAll(client.models.homePerson)) as Person[];
  const household = householdMembers(people) as Person[];
  const sender = (r.targetKind === "PERSON" && people.find((p) => p.id === r.personId)?.name) || "household";
  let target: ReminderTarget | null = null;
  let tripData: TripData = { trips: [], legs: [], reservations: [] };
  if (r.relativeTo) {
    // Before a trip / flight / hotel: try it on the next one coming up.
    tripData = await loadTrips(now);
    const tz = await getHouseholdTimezone(client);
    target = reminderTargets(r.relativeTo as RelativeTo, tripData.trips, tripData.legs, tripData.reservations, tz).filter((t) => t.at > now).sort((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null;
  }
  const msg = testMessage(r.name, await compose(r, target, tripData, sender));
  const audience =
    test.targetKind === "PERSON" ? { targetKind: "PERSON" as const, personId: test.personId, people: household } : { targetKind: "GROUP" as const, groupJid: r.groupJid, people: household };
  await deliver([r], audience, test.channels, msg, people);
  console.log(`reminder-sweep: test of ${r.id} (${r.name}) sent to ${test.targetKind === "PERSON" ? test.personId : "household"} by ${test.channels.join("+")}${test.requestedBy ? ` for ${test.requestedBy}` : ""}`);
  return { test: true, reminderId: r.id };
}

// ── Handler ──────────────────────────────────────────────────────────────

export const handler: Handler = async (event?: { now?: string; reminderId?: string; test?: ReminderTestRequest }) => {
  const now = event?.now ? new Date(event.now) : new Date();
  if (event?.test) return sendTest(event.test, now);
  const householdTz = await getHouseholdTimezone(client);
  console.log(`reminder-sweep: ${now.toISOString()} (${householdTz})`);

  if (now.getUTCMinutes() < 5) {
    await prepUpcomingTrips(now);
    await archiveFinishedTrips(now, householdTz);
  }

  const reminders = (await listAll(client.models.homeReminder, { filter: { status: { eq: "PENDING" } } })).filter(
    (r: Reminder) => !event?.reminderId || r.id === event.reminderId,
  ) as Reminder[];
  if (!reminders.length) return { fired: 0 };

  const people = (await listAll(client.models.homePerson)) as Person[];
  const household = householdMembers(people) as Person[];
  const senderOf = (r: Reminder) => (r.targetKind === "PERSON" && people.find((p) => p.id === r.personId)?.name) || "household";
  const tripData = reminders.some((r) => r.relativeTo) ? await loadTrips(now) : { trips: [], legs: [], reservations: [] };
  const targetsBy = new Map<string, ReminderTarget[]>();
  const targetsFor = (kind: RelativeTo) => {
    if (!targetsBy.has(kind)) targetsBy.set(kind, reminderTargets(kind, tripData.trips, tripData.legs, tripData.reservations, householdTz));
    return targetsBy.get(kind)!;
  };

  let fired = 0;
  let failed = 0;
  let expired = 0;
  const bundles = new Map<string, Reminder[]>();
  const done: Array<{ r: Reminder; occurrence: Date; tz: string }> = [];

  for (const r of reminders) {
    try {
      const personTz = r.targetKind === "PERSON" ? people.find((p) => p.id === r.personId)?.defaultTimezone ?? null : null;
      const tz = resolveReminderTimezone({ targetKind: r.targetKind, targetPersonTz: personTz, householdTz });

      if (r.relativeTo) {
        const targets = targetsFor(r.relativeTo as RelativeTo);
        const due = relativeDue(r, targets, now);
        const sent: string[] = [];
        for (const t of due) {
          const msg = await compose(r, t, tripData, senderOf(r));
          if (msg) await deliver([r], relativeAudience(r, t, household, people), pickedChannels(r), msg, people);
          sent.push(t.key);
          fired++;
        }
        const live = new Set(targets.filter((t) => t.at > now).map((t) => t.key));
        const firedFor = nextFiredFor(r.firedFor, sent, live);
        const updated = { ...r, firedFor };
        const next = nextRelativeFire(updated, targets, now);
        const nextAt = (next ?? new Date(now.getTime() + 7 * 86400_000)).toISOString();
        if (sent.length || JSON.stringify(firedFor) !== JSON.stringify(r.firedFor ?? []) || nextAt.slice(0, 16) !== r.scheduledAt?.slice(0, 16)) {
          await client.models.homeReminder.update({ id: r.id, firedFor, scheduledAt: nextAt, ...(sent.length ? { lastFiredAt: now.toISOString() } : {}) });
        }
        continue;
      }

      const occurrence = timedDue(r, now, tz);
      if (!occurrence) {
        // Not due: keep scheduledAt showing the next time (or expire a finished one).
        const windowStart = now.getTime() - 5 * 60_000;
        const from = r.lastFiredAt && new Date(r.lastFiredAt).getTime() > windowStart ? new Date(r.lastFiredAt) : new Date(windowStart);
        const next = r.rrule ? nextTimedFire(r, from, tz) : nextTimedFire(r, new Date(0), tz);
        if (!next && (r.rrule || r.lastFiredAt)) await client.models.homeReminder.update({ id: r.id, status: "EXPIRED" });
        else if (next && next.toISOString() !== new Date(r.scheduledAt).toISOString()) await client.models.homeReminder.update({ id: r.id, scheduledAt: next.toISOString() });
        continue;
      }
      const key = bundleKey(r);
      if (key) {
        bundles.set(key, [...(bundles.get(key) ?? []), r]);
      } else {
        const msg = await compose(r, null, tripData, senderOf(r));
        if (msg) {
          const audience = r.targetKind === "PERSON" ? { targetKind: "PERSON" as const, personId: r.personId, people: household } : { targetKind: "GROUP" as const, groupJid: r.groupJid, people: household };
          await deliver([r], audience, pickedChannels(r), msg, people);
        }
        fired++;
        // Marked right away: a slow sweep that runs out of time mustn't send it twice.
        if (await markFired(r, occurrence, tz)) expired++;
        continue;
      }
      done.push({ r, occurrence, tz });
    } catch (err) {
      console.error(`reminder-sweep: ${r.id} (${r.name}) failed:`, err);
      failed++;
    }
  }

  for (const group of bundles.values()) {
    const r = group[0];
    try {
      const audience = r.targetKind === "PERSON" ? { targetKind: "PERSON" as const, personId: r.personId, people: household } : { targetKind: "GROUP" as const, groupJid: r.groupJid, people: household };
      await deliver(group, audience, pickedChannels(r), bundledText(group), people);
      fired += group.length;
    } catch (err) {
      console.error(`reminder-sweep: bundle ${group.map((x) => x.id).join(",")} failed:`, err);
      failed += group.length;
      // Not marked fired: the next sweep tries again while it's in the window.
      for (const x of group) {
        const i = done.findIndex((d) => d.r.id === x.id);
        if (i >= 0) done.splice(i, 1);
      }
    }
  }

  for (const { r, occurrence, tz } of done) if (await markFired(r, occurrence, tz)) expired++;

  const result = { fired, expired, failed };
  console.log("reminder-sweep:", JSON.stringify(result));
  return result;
};
