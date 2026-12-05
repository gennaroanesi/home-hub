// Reminders (lib/reminders.ts): one schedule and one message each, sent by
// the reminder sweep on the channels picked. These ops are how Janet, the
// API, `hh` and the apps list and change them (the phone's reminders screen
// and its RemindersSection on a task / event / trip read list_reminders,
// filtered by parentId, and write through save_reminder).

import { z } from "zod/v4";
import { householdMembers } from "../household";
import { getHouseholdTimezone, resolveReminderTimezone } from "../household-settings";
import { listAllPages } from "../list-all";
import { reminderTargets } from "../reminder-content";
import {
  RELATIVE_TO,
  REMINDER_CHANNELS,
  normalizeReminderLink,
  type RelativeTo,
  type ReminderLike,
  describeWhen,
  nextRelativeFire,
  nextTimedFire,
  reminderProblem,
} from "../reminders";
import { legInstant } from "../trip-prep";
import { addDaysYmd, ymdInTimezone } from "../pregnancy";
import { type ReminderBlock, parseBlocks } from "../reminder-blocks";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Person = { id: string; name: string; defaultTimezone?: string | null; active?: boolean | null; groups?: (string | null)[] | null; cognitoUsername?: string | null };

const BlockSchema = z.object({
  id: z.string().describe("Stable id within the reminder, e.g. 'weather'"),
  title: z.string().describe("Section title, e.g. 'Weather'"),
  tool: z.string().nullable().optional().describe("Read tool that feeds it; none = written from instructions alone"),
  input: z.record(z.string(), z.unknown()).nullable().optional().describe("The tool's input; {{today}}, {{today+N}} are filled in"),
  instructions: z.string().nullable().optional().describe("How to write the section"),
  verbatim: z.boolean().nullable().optional().describe("Put the tool's text in exactly (get_money_brief)"),
  enabled: z.boolean().nullable().optional().describe("false = kept but left out"),
});

const ReminderOut = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string().describe("PENDING (active), PAUSED, EXPIRED (done), CANCELLED"),
  to: z.string().describe("A person's name, or 'household'"),
  personId: z.string().nullable(),
  when: z.string().describe("When it fires, in words"),
  next: z.string().nullable().describe("Next time it fires (ISO), null when nothing's coming"),
  message: z.string().nullable(),
  contentKind: z.string().nullable(),
  prompt: z.string().nullable(),
  blocks: z.array(BlockSchema).describe("The content's sections, in order (see save_reminder)"),
  link: z.string().nullable().describe("Web path its phone notification opens; null = the trip it's for / what it belongs to"),
  channels: z.array(z.string()).describe("[] = the person's defaults (WhatsApp + phone notification)"),
  rrule: z.string().nullable(),
  scheduledAt: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  relativeTo: z.string().nullable(),
  offsetMinutes: z.number().nullable(),
  kind: z.string().nullable(),
  lastFiredAt: z.string().nullable(),
  legacyItems: z.boolean().describe("An old-style reminder with items: it no longer fires; recreate it with save_reminder"),
  parentType: z.string().nullable().describe("TASK / EVENT / TRIP it belongs to, if any"),
  parentId: z.string().nullable(),
});

const people = async (ctx: OpContext) => listAllPages<Person>(ctx.client.models.homePerson);

function findPerson(folks: Person[], name: string): Person {
  const want = name.trim().toLowerCase();
  const prefixed = folks.filter((x) => x.name.toLowerCase().startsWith(want));
  const p = folks.find((x) => x.name.toLowerCase() === want) ?? folks.find((x) => x.name.toLowerCase().split(/\s+/)[0] === want) ?? (want && prefixed.length === 1 ? prefixed[0] : undefined);
  if (!p) throw new OpError(`No household member named "${name}". Household: ${folks.map((x) => x.name).join(", ")}`);
  return p;
}

async function loadTargets(ctx: OpContext, tz: string) {
  const today = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
  const [trips, legs, reservations] = await Promise.all([
    listAllPages<any>(ctx.client.models.homeTrip),
    listAllPages<any>(ctx.client.models.homeTripLeg),
    listAllPages<any>(ctx.client.models.homeTripReservation),
  ]);
  const live = trips.filter((t) => !t.endDate || t.endDate >= today);
  return (kind: RelativeTo) => reminderTargets(kind, live, legs, reservations, tz);
}

function nextFire(r: ReminderLike, tz: string, targets: ((k: RelativeTo) => ReturnType<typeof reminderTargets>) | null, now = new Date()): Date | null {
  if (r.status !== "PENDING") return null;
  if (r.relativeTo) return targets ? nextRelativeFire(r, targets(r.relativeTo as RelativeTo), now) : null;
  if (r.rrule) return nextTimedFire(r, r.lastFiredAt && new Date(r.lastFiredAt) > now ? new Date(r.lastFiredAt) : now, tz);
  return r.scheduledAt && !r.lastFiredAt ? new Date(r.scheduledAt) : null;
}

function out(r: any, folks: Person[], householdTz: string, targets: ((k: RelativeTo) => ReturnType<typeof reminderTargets>) | null): z.infer<typeof ReminderOut> {
  const person = r.targetKind === "PERSON" ? folks.find((p) => p.id === r.personId) : undefined;
  const tz = resolveReminderTimezone({ targetKind: r.targetKind, targetPersonTz: person?.defaultTimezone ?? null, householdTz });
  const legacyItems = !r.message && !r.contentKind && !r.prompt && !!r.items;
  return {
    id: r.id,
    name: r.name,
    status: r.status ?? "PENDING",
    to: person?.name ?? (r.targetKind === "PERSON" ? "(someone no longer here)" : "household"),
    personId: r.personId ?? null,
    when: legacyItems ? "old-style reminder with items" : describeWhen(r, tz),
    next: legacyItems ? null : nextFire(r, tz, targets)?.toISOString() ?? null,
    message: r.message ?? null,
    contentKind: r.contentKind ?? null,
    prompt: r.prompt ?? null,
    blocks: parseBlocks(r.blocks),
    link: r.link ?? null,
    channels: (r.channels ?? []).filter(Boolean),
    rrule: r.rrule ?? null,
    scheduledAt: r.scheduledAt ?? null,
    startDate: r.startDate ?? null,
    endDate: r.endDate ?? null,
    relativeTo: r.relativeTo ?? null,
    offsetMinutes: r.offsetMinutes ?? null,
    kind: r.kind ?? null,
    lastFiredAt: r.lastFiredAt ?? null,
    legacyItems,
    parentType: r.parentType ?? null,
    parentId: r.parentId ?? null,
  };
}

async function findReminder(ctx: OpContext, id: string | undefined, query: string | undefined): Promise<any> {
  const all = await listAllPages<any>(ctx.client.models.homeReminder);
  if (id) {
    const r = all.find((x) => x.id === id);
    if (!r) throw new OpError(`No reminder ${id}`);
    return r;
  }
  if (!query?.trim()) throw new OpError("Pass reminderId or query");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = all.filter((r) => r.status !== "CANCELLED" && words.every((w) => r.name.toLowerCase().includes(w)));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new OpError(`No reminder matching "${query}"`);
  throw new OpError(`Several reminders match "${query}": ${hits.map((r) => `${r.name} (${r.id})`).join("; ")}. Pass reminderId.`);
}

/** Blocks as stored, after checking each section's tool only reads. */
async function checkedBlocks(raw: unknown): Promise<ReminderBlock[]> {
  const blocks = parseBlocks(raw ?? []);
  const { findOp } = await import("./registry"); // lazy: the registry imports this file
  for (const b of blocks) {
    const op = b.tool ? findOp(b.tool) : null;
    if (b.tool && op && op.access !== "read") throw new OpError(`Section "${b.title}": ${b.tool} changes things; a section can only read`);
    if (b.tool && !op && !/^(list|get)_[a-z_]+$/.test(b.tool)) throw new OpError(`Section "${b.title}": ${b.tool} isn't a read tool (list_… / get_…)`);
  }
  return blocks;
}

export const listReminders = defineOp({
  name: "list_reminders",
  domain: "reminders",
  access: "read",
  description:
    "The household's reminders: each one's schedule in words, when it fires next, who it goes to, what it sends (a fixed message, a built-in like the week plan or a flight's details, or a prompt Janet answers at send time) and on which channels. Active ones by default. Answers 'what reminders do I have?', 'when's my next medication reminder?'.",
  input: z.object({
    personName: z.string().optional().describe("Only reminders to this person (plus the household's with includeHousehold)."),
    includeHousehold: z.boolean().optional().describe("With personName: also the household's reminders."),
    status: z.enum(["PENDING", "PAUSED", "EXPIRED", "CANCELLED", "ALL"]).optional().describe("Default: PENDING and PAUSED."),
    query: z.string().optional().describe("Words in the name."),
    parentType: z.enum(["TASK", "EVENT", "TRIP"]).optional().describe("Only reminders belonging to this kind of record."),
    parentId: z.string().optional().describe("Only reminders belonging to this task / event / trip (its page's Reminders)."),
    firesOn: z.string().optional().describe("Only reminders that fire on this day: 'today', 'tomorrow' or YYYY-MM-DD (household time)."),
  }),
  output: z.object({ reminders: z.array(ReminderOut) }),
  async run(ctx, input) {
    const [folks, rows, tz] = await Promise.all([people(ctx), listAllPages<any>(ctx.client.models.homeReminder), getHouseholdTimezone(ctx.client)]);
    const person = input.personName ? findPerson(folks, input.personName) : null;
    const words = (input.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const picked = rows.filter((r) => {
      const st = r.status ?? "PENDING";
      if (input.status === "ALL") {
        // everything
      } else if (input.status) {
        if (st !== input.status) return false;
      } else if (st !== "PENDING" && st !== "PAUSED") return false;
      if (person && !(r.personId === person.id || (input.includeHousehold && r.targetKind !== "PERSON"))) return false;
      if (input.parentType && r.parentType !== input.parentType) return false;
      if (input.parentId && r.parentId !== input.parentId) return false;
      return words.every((w) => r.name.toLowerCase().includes(w));
    });
    const targets = picked.some((r) => r.relativeTo && r.status === "PENDING") ? await loadTargets(ctx, tz) : null;
    let list = picked.map((r) => out(r, folks, tz, targets));
    if (input.firesOn) {
      const today = ymdInTimezone(tz);
      const day = input.firesOn === "today" ? today : input.firesOn === "tomorrow" ? addDaysYmd(today, 1) : input.firesOn;
      list = list.filter((r) => r.next && ymdInTimezone(tz, new Date(r.next)) === day);
    }
    list.sort((a, b) => (a.next ?? "9999").localeCompare(b.next ?? "9999") || a.name.localeCompare(b.name));
    return { reminders: list };
  },
});

export const saveReminder = defineOp({
  name: "save_reminder",
  domain: "reminders",
  access: "write",
  description: `Create or change a reminder. Each reminder is ONE schedule and ONE message; for several things (a medication list) make one reminder per thing: ones due at the same time for the same person go out together as one message.
When: \`at\` once (ISO datetime; without an offset it's read in the person's / household's local time), or \`rrule\` repeating ('RRULE:FREQ=DAILY;BYHOUR=8;BYMINUTE=0', in local time) with optional startDate / endDate (a 10-day course), or \`relativeTo\` TRIP / FLIGHT / HOTEL + \`offsetMinutes\` = that long before EACH upcoming trip start (first leg's departure), flight or hotel check-in (one rule covers them all; it goes to the trip's participants).
What: \`message\` (fixed text), and/or \`blocks\`: sections, each fed by a read tool, that Janet writes up at send time (the morning summary and the week plan are reminders like this; before a trip / flight / hotel a section's input can name it with {{tripId}} / {{legId}} / {{reservationId}} and {{lead}}, e.g. get_trip_checklist_status {tripId: "{{tripId}}", lead: "{{lead}}"}, get_flight_brief {legId: "{{legId}}"}, get_hotel_brief {reservationId: "{{reservationId}}"}; with no prompt and only exact (verbatim) sections their text is sent as is), and/or \`prompt\`: the instructions Janet follows at send time (with blocks, the master prompt: tone, order, length, when to answer SKIP so nothing is sent), looking up live data with read-only tools ('What's coming next week in finance: payments, paychecks, balance moves needed, card due dates?').
To: personName, or the household (default). Channels: PUSH (phone notification), WHATSAPP, EMAIL; omit for the person's defaults (WhatsApp + phone, never email).
Changing one: pass reminderId and only the fields to change (null clears).`,
  input: z.object({
    reminderId: z.string().optional(),
    name: z.string().optional().describe("Short label, e.g. 'Ibuprofen', 'Flight check-in'. Required for a new reminder."),
    message: z.string().nullable().optional(),
    contentKind: z.null().optional().describe("Retired built-ins: only null, to clear an old one"),
    prompt: z.string().nullable().optional(),
    blocks: z
      .array(BlockSchema)
      .nullable()
      .optional()
      .describe(
        "The content as sections, in order; replaces the whole list (null clears). Each: id, title, tool (one of Janet's read tools: get_week_plan, get_money_brief, get_weather_briefing, get_pregnancy_status, list_tasks, list_calendar_events, list_calendar_days, list_trips, get_home_devices, list_reminders, get_finance_summary…), input (that tool's input; strings may use {{today}}, {{today+1}}), instructions (how to write it), verbatim (put the tool's exact text in, for money), enabled. At send time the tools run and Janet writes the message following \`prompt\`. To change one section, read the list with list_reminders and send it back changed.",
      ),
    link: z
      .string()
      .nullable()
      .optional()
      .describe("Where tapping its phone notification goes: a web path ('/week', '/finance/budget', '/trips/{{tripId}}'); null = the trip it fires for or what it belongs to, else just the app"),
    at: z.string().nullable().optional().describe("One-time: ISO datetime"),
    rrule: z.string().nullable().optional(),
    startDate: z.string().nullable().optional().describe("YYYY-MM-DD"),
    endDate: z.string().nullable().optional().describe("YYYY-MM-DD, inclusive"),
    relativeTo: z.enum(RELATIVE_TO).nullable().optional(),
    offsetMinutes: z.number().int().min(0).max(60 * 24 * 60).nullable().optional().describe("How long before (1440 = a day)"),
    personName: z.string().nullable().optional().describe("Who it goes to; null or 'household' = the household"),
    personId: z.string().nullable().optional().describe("Same as personName, by id; null = the household"),
    channels: z.array(z.enum(REMINDER_CHANNELS)).nullable().optional(),
    kind: z.string().nullable().optional().describe("Free label, e.g. medication"),
    status: z.enum(["PENDING", "PAUSED"]).optional(),
    parentType: z.enum(["TASK", "EVENT", "TRIP"]).nullable().optional().describe("What it belongs to (its page lists it; deleting that deletes it)"),
    parentId: z.string().nullable().optional(),
  }),
  output: z.object({ reminder: ReminderOut }),
  async run(ctx, input) {
    const [folks, tz] = await Promise.all([people(ctx), getHouseholdTimezone(ctx.client)]);
    const existing = input.reminderId ? await findReminder(ctx, input.reminderId, undefined) : null;
    if (!existing && !input.name?.trim()) throw new OpError("A new reminder needs a name");

    const patch: Record<string, unknown> = {};
    const set = (k: string, v: unknown) => {
      if (v !== undefined) patch[k] = typeof v === "string" ? v.trim() || null : v;
    };
    set("name", input.name);
    set("message", input.message);
    set("contentKind", input.contentKind);
    set("prompt", input.prompt);
    set("rrule", input.rrule);
    set("startDate", input.startDate);
    set("endDate", input.endDate);
    set("relativeTo", input.relativeTo);
    set("offsetMinutes", input.offsetMinutes);
    set("kind", input.kind);
    set("parentType", input.parentType);
    set("parentId", input.parentId);
    if (input.channels !== undefined) patch.channels = input.channels ?? [];
    if (input.link !== undefined) {
      const link = normalizeReminderLink(input.link);
      if (input.link?.trim() && !link) throw new OpError(`"${input.link}" isn't a Home Hub link: use a path like /week`);
      patch.link = link;
    }
    if (input.status) patch.status = input.status;
    if (input.blocks !== undefined) {
      const blocks = await checkedBlocks(input.blocks);
      patch.blocks = blocks.length ? JSON.stringify(blocks) : null;
    }
    if (input.personId !== undefined) {
      if (!input.personId) Object.assign(patch, { targetKind: "GROUP", personId: null });
      else if (!folks.some((p) => p.id === input.personId)) throw new OpError(`No person ${input.personId}`);
      else Object.assign(patch, { targetKind: "PERSON", personId: input.personId });
    } else if (input.personName !== undefined) {
      const name = input.personName?.trim();
      if (!name || /^(household|everyone|group)$/i.test(name)) Object.assign(patch, { targetKind: "GROUP", personId: null });
      else Object.assign(patch, { targetKind: "PERSON", personId: findPerson(householdMembers(folks), name).id });
    } else if (!existing) Object.assign(patch, { targetKind: "GROUP", personId: null });

    const merged: any = { ...(existing ?? {}), ...patch };
    // Picking one kind of timing clears the others.
    if (input.relativeTo) patch.rrule = merged.rrule = null;
    if (input.rrule) {
      Object.assign(patch, { relativeTo: null, offsetMinutes: null });
      Object.assign(merged, { relativeTo: null, offsetMinutes: null });
    }
    const person = merged.targetKind === "PERSON" ? folks.find((p) => p.id === merged.personId) : undefined;
    const localTz = resolveReminderTimezone({ targetKind: merged.targetKind, targetPersonTz: person?.defaultTimezone ?? null, householdTz: tz });
    if (input.at) {
      const at = /[zZ]|[+-]\d{2}:?\d{2}$/.test(input.at) ? new Date(input.at) : legInstant(input.at, localTz);
      if (!at || isNaN(at.getTime())) throw new OpError(`Can't read the time "${input.at}"`);
      Object.assign(patch, { scheduledAt: at.toISOString(), rrule: null, relativeTo: null, offsetMinutes: null, lastFiredAt: null });
      Object.assign(merged, patch);
    }
    if (input.rrule && !/^RRULE:/i.test(input.rrule)) merged.rrule = patch.rrule = `RRULE:${input.rrule.trim()}`;
    // A legacy row being rewritten drops its items.
    if (existing?.items && (merged.message || merged.prompt || merged.blocks)) patch.items = null;

    const problem = reminderProblem(merged);
    if (problem) throw new OpError(problem);

    // scheduledAt is required and shows the next time: work it out (the sweep keeps it current).
    const timingChanged = ["rrule", "startDate", "endDate", "relativeTo", "offsetMinutes"].some((k) => k in patch) || !!input.at;
    if (timingChanged || !existing) {
      if (merged.rrule) {
        const next = nextTimedFire({ ...merged, lastFiredAt: null }, new Date(), localTz);
        if (!next) throw new OpError("That repeat never fires (check the end date)");
        patch.scheduledAt = next.toISOString();
        patch.lastFiredAt = null;
      } else if (merged.relativeTo) {
        patch.scheduledAt = merged.scheduledAt ?? new Date().toISOString();
        if (!existing || existing.relativeTo !== merged.relativeTo) patch.firedFor = [];
      }
      if (!existing || existing.status === "EXPIRED") patch.status = patch.status ?? "PENDING";
    }

    let row: any;
    if (existing) {
      const { data, errors } = await ctx.client.models.homeReminder.update({ id: existing.id, ...patch });
      if (errors?.length) throw new Error(errors[0].message);
      row = data;
    } else {
      const { data, errors } = await ctx.client.models.homeReminder.create({ useLlm: false, ...patch, status: patch.status ?? "PENDING", createdBy: ctx.actor.personName ?? null });
      if (errors?.length) throw new Error(errors[0].message);
      row = data;
    }
    const targets = row.relativeTo ? await loadTargets(ctx, tz) : null;
    return { reminder: out(row, folks, tz, targets) };
  },
});

export const setReminderStatus = defineOp({
  name: "set_reminder_status",
  domain: "reminders",
  access: "write",
  description: "Pause a reminder ('pause my vitamins while I travel') or resume it (it picks up at its next time; missed ones aren't sent). Find it by reminderId or words in its name.",
  input: z.object({
    reminderId: z.string().optional(),
    query: z.string().optional(),
    status: z.enum(["PAUSED", "PENDING"]).describe("PAUSED to pause, PENDING to resume"),
  }),
  output: z.object({ reminder: ReminderOut }),
  async run(ctx, input) {
    const r = await findReminder(ctx, input.reminderId, input.query);
    const [folks, tz] = await Promise.all([people(ctx), getHouseholdTimezone(ctx.client)]);
    const patch: Record<string, unknown> = { status: input.status };
    if (input.status === "PENDING" && r.rrule) {
      // Resume from now: the occurrences missed while paused are skipped.
      const person = r.targetKind === "PERSON" ? folks.find((p) => p.id === r.personId) : undefined;
      const localTz = resolveReminderTimezone({ targetKind: r.targetKind, targetPersonTz: person?.defaultTimezone ?? null, householdTz: tz });
      const now = new Date();
      const next = nextTimedFire({ ...r, lastFiredAt: null }, now, localTz);
      if (!next) throw new OpError("It has no times left (past its end date)");
      Object.assign(patch, { scheduledAt: next.toISOString(), lastFiredAt: new Date(now.getTime() - 60_000).toISOString() });
    }
    const { data, errors } = await ctx.client.models.homeReminder.update({ id: r.id, ...patch });
    if (errors?.length) throw new Error(errors[0].message);
    return { reminder: out(data, folks, tz, null) };
  },
});

export const deleteReminder = defineOp({
  name: "delete_reminder",
  domain: "reminders",
  access: "write",
  description: "Delete a reminder for good (cancel it). Find it by reminderId or words in its name.",
  input: z.object({ reminderId: z.string().optional(), query: z.string().optional() }),
  output: z.object({ deleted: z.object({ id: z.string(), name: z.string() }) }),
  async run(ctx, input) {
    const r = await findReminder(ctx, input.reminderId, input.query);
    const { errors } = await ctx.client.models.homeReminder.delete({ id: r.id });
    if (errors?.length) throw new Error(errors[0].message);
    return { deleted: { id: r.id, name: r.name } };
  },
});

export const sendTestReminder = defineOp({
  name: "send_test_reminder",
  domain: "reminders",
  access: "write",
  description:
    "Send a reminder once now as a test, to whoever you pick, without changing it (it still fires at its own time). For trying out a summary: Janet writes it from its sections and prompt exactly as she would when it fires (one before a trip / flight / hotel uses the next upcoming one) and it goes out marked as a test; if she'd skip it today, a note saying so goes out instead. `to`: 'household' = the family WhatsApp group and / or every household member's phone, or a person's name = their WhatsApp DM / phone / email. `channels` picks how. Pass prompt / message / blocks to try unsaved changes. It's written in the background and arrives in a minute or two.",
  input: z.object({
    reminderId: z.string().optional(),
    query: z.string().optional().describe("Words in its name, instead of reminderId"),
    to: z.string().describe("'household' or a household member's name"),
    channels: z.array(z.enum(REMINDER_CHANNELS)).min(1).describe("WHATSAPP (the group, or the person's DM), PUSH (phones), EMAIL"),
    prompt: z.string().nullable().optional().describe("Try this prompt instead of the saved one"),
    message: z.string().nullable().optional().describe("Try this fixed text instead of the saved one"),
    blocks: z.array(BlockSchema).nullable().optional().describe("Try these sections instead of the saved ones"),
    link: z.string().nullable().optional().describe("Try this notification link instead of the saved one"),
  }),
  output: z.object({ started: z.boolean(), reminder: z.object({ id: z.string(), name: z.string() }), to: z.string(), channels: z.array(z.string()), note: z.string() }),
  async run(ctx, input) {
    if (!ctx.testReminder) throw new OpError("Test sends aren't available from here");
    const r = await findReminder(ctx, input.reminderId, input.query);
    const name = input.to.trim();
    const household = !name || /^(household|everyone|group|family)$/i.test(name);
    const person = household ? null : findPerson(householdMembers(await people(ctx)), name);
    const draft: Record<string, unknown> = {};
    if (input.prompt !== undefined) draft.prompt = input.prompt?.trim() || null;
    if (input.message !== undefined) draft.message = input.message?.trim() || null;
    if (input.blocks !== undefined) draft.blocks = await checkedBlocks(input.blocks);
    if (input.link !== undefined) draft.link = normalizeReminderLink(input.link);
    await ctx.testReminder({
      reminderId: r.id,
      targetKind: person ? "PERSON" : "GROUP",
      personId: person?.id ?? null,
      channels: input.channels,
      draft: Object.keys(draft).length ? draft : null,
      requestedBy: ctx.actor.personName ?? ctx.actor.username ?? null,
    });
    return {
      started: true,
      reminder: { id: r.id, name: r.name },
      to: person?.name ?? "household",
      channels: input.channels,
      note: "Janet is writing it now; it arrives in a minute or two, marked as a test.",
    };
  },
});

export const reminderOps = [listReminders, saveReminder, setReminderStatus, deleteReminder, sendTestReminder] as const;
