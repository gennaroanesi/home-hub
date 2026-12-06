/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpContext } from "./context";
import { runOp } from "./registry";

const people = [
  { id: "g", name: "Gennaro", cognitoUsername: "g", groups: ["home-users"] },
  { id: "c", name: "Cristine", cognitoUsername: "c", groups: ["home-users"] },
];

function table(rows: any[]) {
  return {
    list: async () => ({ data: rows, nextToken: null }),
    get: async ({ id }: any) => ({ data: rows.find((r) => r.id === id) ?? null }),
    create: async (row: any) => {
      const saved = { id: `r${rows.length + 1}`, ...row };
      rows.push(saved);
      return { data: saved };
    },
    update: async ({ id, ...patch }: any) => {
      const row = rows.find((r) => r.id === id);
      Object.assign(row, patch);
      return { data: row };
    },
    delete: async ({ id }: any) => {
      rows.splice(rows.findIndex((r) => r.id === id), 1);
      return { data: { id } };
    },
  };
}

function setup(reminders: any[] = []) {
  const rows = reminders.map((r) => ({ ...r }));
  const ctx: OpContext = {
    client: {
      models: {
        homeReminder: table(rows),
        homePerson: table(people),
        homeSettings: table([]),
        homeTrip: table([{ id: "t1", name: "Panama", startDate: "2026-12-12", endDate: "2026-12-20", participantIds: ["g"] }]),
        homeTripLeg: table([{ id: "l1", tripId: "t1", mode: "COMMERCIAL_FLIGHT", departAt: "2026-12-12T14:05", fromLocation: { timezone: "America/Chicago" } }]),
        homeTripReservation: table([]),
      },
    },
    storage: { storeFromUrl: async () => "", copyUpload: async () => "" },
    actor: { via: "whatsapp", personName: "Gennaro" },
  };
  return { ctx, rows };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("save_reminder", () => {
  it("a repeating reminder to a person: next time in local time", async () => {
    const { ctx, rows } = setup();
    const out: any = await runOp(ctx, "save_reminder", { name: "Ibuprofen", message: "Ibuprofen 600mg", rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0", endDate: "2026-12-05", personName: "cristine", channels: ["PUSH"] });
    expect(out.error).toBeUndefined();
    expect(out.result.reminder).toMatchObject({ to: "Cristine", when: "daily @ 9:00am until 2026-12-05", next: "2026-12-02T15:00:00.000Z", channels: ["PUSH"] });
    expect(rows[0]).toMatchObject({ rrule: "RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0", targetKind: "PERSON", personId: "c", status: "PENDING", scheduledAt: "2026-12-02T15:00:00.000Z" });
  });

  it("before each flight: the next one comes from the trips", async () => {
    const { ctx } = setup();
    const out: any = await runOp(ctx, "save_reminder", { name: "Check in", relativeTo: "FLIGHT", offsetMinutes: 1440, blocks: [{ id: "flight", title: "Flight", tool: "get_flight_brief", input: { legId: "{{legId}}" }, verbatim: true }] });
    expect(out.result.reminder).toMatchObject({ to: "household", when: "1 day before each flight", next: "2026-12-11T20:05:00.000Z" });
  });

  it("refuses what can't work, and a local one-time `at` is read in the household's timezone", async () => {
    const { ctx } = setup();
    const bad: any = await runOp(ctx, "save_reminder", { name: "x", contentKind: "FLIGHT", relativeTo: "FLIGHT" } as any);
    expect(bad.error).toBeDefined(); // built-ins are retired: sections instead
    const none: any = await runOp(ctx, "save_reminder", { name: "x", message: "hi" });
    expect(none.error).toMatch(/when/);
    const once: any = await runOp(ctx, "save_reminder", { name: "Call", message: "Call the vet", at: "2026-12-03T09:30" });
    expect(once.result.reminder.next).toBe("2026-12-03T15:30:00.000Z");
  });

  it("editing switches the timing and drops a legacy row's items", async () => {
    const { ctx, rows } = setup([{ id: "old", name: "Meds", items: "[]", status: "PENDING", targetKind: "GROUP", scheduledAt: "2026-11-01T00:00:00Z" }]);
    const out: any = await runOp(ctx, "save_reminder", { reminderId: "old", message: "Meds", rrule: "RRULE:FREQ=DAILY;BYHOUR=20;BYMINUTE=0" });
    expect(out.result.reminder.legacyItems).toBe(false);
    expect(rows[0]).toMatchObject({ items: null, scheduledAt: "2026-12-03T02:00:00.000Z" });
  });
});

describe("reminders made of sections", () => {
  const blocks = [
    { id: "week", title: "The week", tool: "get_week_plan" },
    { id: "money", title: "Money", tool: "get_money_brief", input: { ledger: "household" }, verbatim: true },
  ];

  it("saves sections with a prompt, and lists them back", async () => {
    const { ctx, rows } = setup();
    const out: any = await runOp(ctx, "save_reminder", { name: "Week ahead", blocks, prompt: "Short; SKIP if the week is reviewed.", rrule: "FREQ=WEEKLY;BYDAY=SU;BYHOUR=17;BYMINUTE=0" });
    expect(out.error).toBeUndefined();
    expect(out.result.reminder.blocks).toEqual([
      { id: "week", title: "The week", tool: "get_week_plan", input: null, instructions: null, verbatim: null, enabled: null },
      { id: "money", title: "Money", tool: "get_money_brief", input: { ledger: "household" }, instructions: null, verbatim: true, enabled: null },
    ]);
    expect(JSON.parse(rows[0].blocks)).toHaveLength(2);
    const cleared: any = await runOp(ctx, "save_reminder", { reminderId: rows[0].id, blocks: null });
    expect(cleared.result.reminder.blocks).toEqual([]);
    expect(rows[0].blocks).toBeNull();
  });

  it("refuses a section fed by a tool that changes things, and the retired built-ins", async () => {
    const { ctx } = setup();
    const bad: any = await runOp(ctx, "save_reminder", { name: "x", blocks: [{ id: "a", title: "A", tool: "save_reminder" }], rrule: "FREQ=DAILY" });
    expect(bad.error).toMatch(/can only read/);
    const odd: any = await runOp(ctx, "save_reminder", { name: "x", blocks: [{ id: "a", title: "A", tool: "send_whatsapp_message" }], rrule: "FREQ=DAILY" });
    expect(odd.error).toMatch(/isn't a read tool/);
    const old: any = await runOp(ctx, "save_reminder", { name: "x", contentKind: "MORNING_SUMMARY", rrule: "FREQ=DAILY" });
    expect(old.error).toBeDefined();
  });
});

describe("pausing, resuming, deleting", () => {
  it("resuming skips what was missed while paused", async () => {
    const { ctx, rows } = setup([{ id: "v", name: "Vitamins", message: "Vitamins", rrule: "RRULE:FREQ=DAILY;BYHOUR=8;BYMINUTE=0", status: "PAUSED", targetKind: "GROUP", scheduledAt: "2026-11-20T14:00:00Z" }]);
    const out: any = await runOp(ctx, "set_reminder_status", { query: "vitamins", status: "PENDING" });
    expect(out.result.reminder).toMatchObject({ status: "PENDING", next: "2026-12-02T14:00:00.000Z" });
    expect(rows[0].scheduledAt).toBe("2026-12-02T14:00:00.000Z");
    const del: any = await runOp(ctx, "delete_reminder", { reminderId: "v" });
    expect(del.result.deleted.name).toBe("Vitamins");
    expect(rows).toHaveLength(0);
  });
});

describe("notification links", () => {
  it("saves a link as a web path, refuses another site's, clears with null", async () => {
    const { ctx, rows } = setup();
    const out: any = await runOp(ctx, "save_reminder", { name: "Week", message: "Plan the week", rrule: "FREQ=WEEKLY;BYDAY=SU;BYHOUR=17;BYMINUTE=0", link: "https://home.cristinegennaro.com/week" });
    expect(out.result.reminder.link).toBe("/week");
    const bad: any = await runOp(ctx, "save_reminder", { reminderId: rows[0].id, link: "https://example.com/x" });
    expect(bad.error).toMatch(/isn't a Home Hub link/);
    const cleared: any = await runOp(ctx, "save_reminder", { reminderId: rows[0].id, link: null });
    expect(cleared.result.reminder.link).toBeNull();
  });
});

describe("send_test_reminder", () => {
  const summary = { id: "m", name: "Morning summary", prompt: "Write it.", rrule: "RRULE:FREQ=DAILY;BYHOUR=6;BYMINUTE=0", status: "PENDING", targetKind: "GROUP", scheduledAt: "2026-12-03T12:00:00Z" };

  it("starts a test for the picked person and channels, with unsaved changes, leaving the reminder alone", async () => {
    const { ctx, rows } = setup([summary]);
    const testReminder = vi.fn(async () => {});
    ctx.testReminder = testReminder;
    const out: any = await runOp(ctx, "send_test_reminder", { query: "morning", to: "cris", channels: ["WHATSAPP"], blocks: [{ id: "w", title: "Weather", tool: "get_weather_briefing" }] });
    expect(out.result).toMatchObject({ started: true, to: "Cristine", channels: ["WHATSAPP"] });
    expect(testReminder).toHaveBeenCalledWith(
      expect.objectContaining({ reminderId: "m", targetKind: "PERSON", personId: "c", channels: ["WHATSAPP"], draft: { blocks: [expect.objectContaining({ id: "w", tool: "get_weather_briefing" })] } }),
    );
    expect(rows[0]).toEqual(summary);
  });

  it("the household = the group / everyone's phones; refuses where it can't run and sections that write", async () => {
    const { ctx } = setup([summary]);
    expect(((await runOp(ctx, "send_test_reminder", { reminderId: "m", to: "household", channels: ["PUSH"] })) as any).error).toMatch(/aren't available/);
    const testReminder = vi.fn(async () => {});
    ctx.testReminder = testReminder;
    await runOp(ctx, "send_test_reminder", { reminderId: "m", to: "household", channels: ["PUSH"] });
    expect(testReminder).toHaveBeenCalledWith(expect.objectContaining({ targetKind: "GROUP", personId: null, channels: ["PUSH"], draft: null }));
    const bad: any = await runOp(ctx, "send_test_reminder", { reminderId: "m", to: "household", channels: ["PUSH"], blocks: [{ id: "a", title: "A", tool: "save_reminder" }] });
    expect(bad.error).toMatch(/can only read/);
  });
});
