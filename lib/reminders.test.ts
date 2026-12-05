import { describe, expect, it } from "vitest";
import { bundleKey, bundledText, nextFiredFor, nextRelativeFire, offsetLabel, relativeDue, reminderProblem, timedDue, type ReminderTarget } from "./reminders";

const TZ = "America/Chicago";

describe("time-based reminders", () => {
  it("a one-time reminder fires once, early by up to 15 minutes, and late if a sweep missed it", () => {
    const r = { name: "Call", scheduledAt: "2026-12-02T15:00:00Z" };
    expect(timedDue(r, new Date("2026-12-02T14:40:00Z"), TZ)).toBeNull();
    expect(timedDue(r, new Date("2026-12-02T14:50:00Z"), TZ)?.toISOString()).toBe("2026-12-02T15:00:00.000Z");
    expect(timedDue(r, new Date("2026-12-02T18:00:00Z"), TZ)?.toISOString()).toBe("2026-12-02T15:00:00.000Z");
    expect(timedDue({ ...r, lastFiredAt: "2026-12-02T15:00:00.000Z" }, new Date("2026-12-02T15:01:00Z"), TZ)).toBeNull();
  });

  it("a repeating reminder fires each occurrence once, in local time, until its end date", () => {
    // Every day at 9:00 Chicago = 15:00 UTC in December.
    const r = { name: "Vitamins", rrule: "RRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0", endDate: "2026-12-04" };
    const first = timedDue(r, new Date("2026-12-02T15:02:00Z"), TZ);
    expect(first?.toISOString()).toBe("2026-12-02T15:00:00.000Z");
    expect(timedDue({ ...r, lastFiredAt: first!.toISOString() }, new Date("2026-12-02T15:04:00Z"), TZ)).toBeNull();
    expect(timedDue({ ...r, lastFiredAt: first!.toISOString() }, new Date("2026-12-03T14:50:00Z"), TZ)?.toISOString()).toBe("2026-12-03T15:00:00.000Z");
    // The end date's own day still fires; the day after doesn't.
    expect(timedDue({ ...r, lastFiredAt: "2026-12-03T15:00:00.000Z" }, new Date("2026-12-04T15:00:00Z"), TZ)?.toISOString()).toBe("2026-12-04T15:00:00.000Z");
    expect(timedDue({ ...r, lastFiredAt: "2026-12-04T15:00:00.000Z" }, new Date("2026-12-05T15:00:00Z"), TZ)).toBeNull();
  });
});

describe("reminders before each trip / flight / hotel", () => {
  const t = (key: string, at: string): ReminderTarget => ({ key, at: new Date(at), label: key, tripId: "t" });
  const r = { name: "Flight check-in", relativeTo: "FLIGHT", offsetMinutes: 1440, firedFor: ["leg-old"] };
  const now = new Date("2026-12-11T15:00:00Z");

  it("fires once per target when its time minus the offset comes, not after it starts", () => {
    const targets = [t("leg-1", "2026-12-12T15:05:00Z"), t("leg-2", "2026-12-14T15:00:00Z"), t("leg-old", "2026-12-12T15:00:00Z"), t("gone", "2026-12-11T14:00:00Z")];
    expect(relativeDue(r, targets, now).map((x) => x.key)).toEqual(["leg-1"]);
    expect(relativeDue({ ...r, firedFor: ["leg-1"] }, targets, now).map((x) => x.key)).toEqual(["leg-old"]);
  });

  it("still goes out a few hours late (a trip added close to it), and shows when the next one is", () => {
    expect(relativeDue(r, [t("late", "2026-12-12T11:00:00Z")], now).map((x) => x.key)).toEqual(["late"]);
    expect(nextRelativeFire(r, [t("leg-2", "2026-12-14T15:00:00Z")], now)?.toISOString()).toBe("2026-12-13T15:00:00.000Z");
    expect(nextFiredFor(["leg-old", "past"], ["leg-1"], new Set(["leg-old", "leg-1"]))).toEqual(["leg-old", "leg-1"]);
  });
});

describe("bundling and checks", () => {
  it("bundles only plain messages for the same people and channels", () => {
    const a = { name: "Ibuprofen", message: "Ibuprofen 600mg", targetKind: "PERSON", personId: "c", channels: ["PUSH"] };
    const b = { name: "Amoxicillin", message: "Amoxicillin 500mg", targetKind: "PERSON", personId: "c", channels: ["PUSH"] };
    expect(bundleKey(a)).toBe(bundleKey(b));
    expect(bundleKey({ ...a, prompt: "say hi" })).toBeNull();
    expect(bundleKey({ ...a, channels: ["EMAIL"] })).not.toBe(bundleKey(b));
    expect(bundledText([a, b])).toEqual({ title: "Reminders", text: "• Ibuprofen 600mg\n• Amoxicillin 500mg" });
    expect(bundledText([a])).toEqual({ title: "Ibuprofen", text: "Ibuprofen 600mg" });
  });

  it("checks a reminder makes sense", () => {
    expect(reminderProblem({ name: "x" })).toMatch(/what it sends/);
    expect(reminderProblem({ name: "x", message: "hi" })).toMatch(/when/);
    expect(reminderProblem({ name: "x", contentKind: "FLIGHT", relativeTo: "FLIGHT" })).toMatch(/made of sections/);
    expect(reminderProblem({ name: "x", contentKind: "WEEK_PLAN", rrule: "RRULE:FREQ=WEEKLY;BYDAY=SU;BYHOUR=17;BYMINUTE=0" })).toMatch(/made of sections/);
    expect(reminderProblem({ name: "x", blocks: [{ id: "f", title: "Flight", tool: "get_flight_brief", input: { legId: "{{legId}}" } }], relativeTo: "FLIGHT", rrule: "RRULE:FREQ=DAILY" })).toMatch(/no repeat/);
    expect(reminderProblem({ name: "x", blocks: [{ id: "w", title: "Week", tool: "get_week_plan" }], rrule: "RRULE:FREQ=WEEKLY;BYDAY=SU;BYHOUR=17;BYMINUTE=0" })).toBeNull();
    expect(reminderProblem({ name: "x", blocks: [{ id: "w", title: "Week", tool: "get_week_plan", enabled: false }], rrule: "RRULE:FREQ=DAILY" })).toMatch(/what it sends/);
    expect(reminderProblem({ name: "x", prompt: "What's coming?", relativeTo: "HOTEL", offsetMinutes: 1440 })).toBeNull();
    expect(offsetLabel(1440)).toBe("1 day");
    expect(offsetLabel(300)).toBe("5 hours");
    expect(offsetLabel(45)).toBe("45 minutes");
  });
});

describe("where a notification opens", () => {
  it("its own link, else the trip it's for, else what it belongs to", async () => {
    const { normalizeReminderLink, reminderLink } = await import("./reminders");
    expect(normalizeReminderLink("week")).toBe("/week");
    expect(normalizeReminderLink("https://home.cristinegennaro.com/finance/budget?x=1")).toBe("/finance/budget?x=1");
    expect(normalizeReminderLink("https://example.com/x")).toBeNull();
    expect(reminderLink({ link: "/week" })).toBe("/week");
    expect(reminderLink({ link: "/wardrobe/p1/trips?trip={{tripId}}" }, { tripId: "t1" })).toBe("/wardrobe/p1/trips?trip=t1");
    expect(reminderLink({}, { tripId: "t1" })).toBe("/trips/t1");
    expect(reminderLink({ parentType: "TASK", parentId: "k1" })).toBe("/tasks?task=k1");
    expect(reminderLink({ parentType: "EVENT", parentId: "e1" })).toBe("/calendar?event=e1");
    expect(reminderLink({})).toBeNull();
  });
});
