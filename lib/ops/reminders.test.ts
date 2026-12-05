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
    const out: any = await runOp(ctx, "save_reminder", { name: "Check in", relativeTo: "FLIGHT", offsetMinutes: 1440, contentKind: "FLIGHT" });
    expect(out.result.reminder).toMatchObject({ to: "household", when: "1 day before each flight", next: "2026-12-11T20:05:00.000Z" });
  });

  it("refuses what can't work, and a local one-time `at` is read in the household's timezone", async () => {
    const { ctx } = setup();
    const bad: any = await runOp(ctx, "save_reminder", { name: "x", contentKind: "FLIGHT", rrule: "FREQ=DAILY" });
    expect(bad.error).toMatch(/before each flight/);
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

describe("morning summary options", () => {
  const morning = { id: "m", name: "Morning summary", contentKind: "MORNING_SUMMARY", rrule: "RRULE:FREQ=DAILY;BYHOUR=6;BYMINUTE=0", status: "PENDING", targetKind: "GROUP", scheduledAt: "2026-12-03T12:00:00Z" };

  it("patches only the keys passed; null puts one back to its default", async () => {
    const { ctx, rows } = setup([morning]);
    let out: any = await runOp(ctx, "save_reminder", { reminderId: "m", options: { sections: { weather: false }, money: { personal: false, lowWithinDays: 7 } } });
    expect(out.error).toBeUndefined();
    expect(out.result.reminder.options).toEqual({ sections: { weather: false }, money: { personal: false, lowWithinDays: 7 } });
    expect(out.result.reminder.optionsSummary).toBe("without Weather; money: personal off, dips within 7 days");
    out = await runOp(ctx, "save_reminder", { reminderId: "m", options: { money: { personal: null } } });
    expect(out.result.reminder.options).toEqual({ sections: { weather: false }, money: { lowWithinDays: 7 } });
    out = await runOp(ctx, "save_reminder", { reminderId: "m", options: null });
    expect(out.result.reminder.options).toEqual({});
    expect(rows[0].options).toBeNull();
  });

  it("only the morning summary and week plan take options, each its own", async () => {
    const { ctx } = setup();
    const out: any = await runOp(ctx, "save_reminder", { name: "x", message: "hi", rrule: "FREQ=DAILY", options: { sections: { weather: false } } });
    expect(out.error).toMatch(/only for MORNING_SUMMARY, WEEK_PLAN/);
    const wrong: any = await runOp(ctx, "save_reminder", { name: "Week", contentKind: "WEEK_PLAN", rrule: "FREQ=WEEKLY;BYDAY=SU;BYHOUR=17", options: { money: { personal: false } } });
    expect(wrong.error).toMatch(/takes options week, not money/);
    const ok: any = await runOp(ctx, "save_reminder", { name: "Week", contentKind: "WEEK_PLAN", rrule: "FREQ=WEEKLY;BYDAY=SU;BYHOUR=17", options: { week: { pets: false } } });
    expect(ok.result.reminder.options).toEqual({ week: { pets: false } });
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
