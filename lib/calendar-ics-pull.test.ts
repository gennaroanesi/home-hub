// The read-only (ICS) feed pull: one row per occurrence, nothing rewritten
// when nothing changed, renames kept, failed writes reported.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./reminder-parent", () => ({ cascadeDeleteRemindersFor: async () => {} }));
const { icsEntries, pullIcsFeed } = await import("./calendar-sync");
const { seriesKey } = await import("./calendar-feeds");

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const table = new Map<string, Row>();
let writes = 0;
let failCreates = false;
let seq = 0;
const client = {
  models: {
    homeCalendarEvent: {
      list: async ({ filter }: { filter?: { feedId?: { eq: string } } }) => ({
        data: [...table.values()].filter((r) => !filter?.feedId || r.feedId === filter.feedId.eq).map((r) => ({ ...r })),
        nextToken: null,
      }),
      create: async (row: Row) => {
        if (failCreates) return { data: null, errors: [{ message: "Variable 'input' has an invalid value" }] };
        writes++;
        const id = `r${++seq}`;
        table.set(id, { ...row, id });
        return { data: table.get(id) };
      },
      update: async (patch: Row) => {
        writes++;
        table.set(patch.id, { ...table.get(patch.id), ...patch });
        return { data: table.get(patch.id) };
      },
      delete: async ({ id }: { id: string }) => {
        writes++;
        table.delete(id);
        return { data: {} };
      },
    },
  },
};

const UID = "1eos92ei6d3bduoe3haf8rlh8g_R20261130T193000@google.com";
// How Google's busy-only work calendar sends a weekly meeting: each
// occurrence as an edited one (RECURRENCE-ID) under the meeting's UID, no RRULE.
const occurrence = (day: string, uid = UID) => `BEGIN:VEVENT
DTSTART:202612${day}T193000Z
DTEND:202612${day}T200000Z
DTSTAMP:20261208T000000Z
UID:${uid}
RECURRENCE-ID:202612${day}T193000Z
SUMMARY:Busy
END:VEVENT`;
const ics = (...events: string[]) => `BEGIN:VCALENDAR\nVERSION:2.0\n${events.join("\n")}\nEND:VCALENDAR`;
const weekly = ics(occurrence("07"), occurrence("14"), occurrence("21"));

beforeEach(() => {
  table.clear();
  writes = 0;
  failCreates = false;
});

describe("icsEntries", () => {
  it("keeps every occurrence sent without a rule, each under its own key", () => {
    const keys = icsEntries(weekly).map((e) => e.key);
    expect(keys).toEqual([`${UID}#2026-12-07T19:30:00.000Z`, `${UID}#2026-12-14T19:30:00.000Z`, `${UID}#2026-12-21T19:30:00.000Z`]);
  });

  it("keeps a repeating event with its rule as one row", () => {
    const series = ics(`BEGIN:VEVENT\nDTSTART:20261207T193000Z\nDTEND:20261207T200000Z\nRRULE:FREQ=WEEKLY\nUID:s@x\nSUMMARY:Standup\nEND:VEVENT`);
    const e = icsEntries(series);
    expect(e.map((x) => x.key)).toEqual(["s@x"]);
    expect(e[0].payload.recurrence).toContain("FREQ=WEEKLY");
  });
});

describe("seriesKey", () => {
  it("ties a meeting's occurrences and Google's split series together", () => {
    expect(seriesKey(`${UID}#2026-12-07T19:30:00.000Z`)).toBe("1eos92ei6d3bduoe3haf8rlh8g@google.com");
    expect(seriesKey("1eos92ei6d3bduoe3haf8rlh8g_R20270104T193000@google.com")).toBe("1eos92ei6d3bduoe3haf8rlh8g@google.com");
    expect(seriesKey("040000008200E00074C5B7101A82E008")).toBe("040000008200E00074C5B7101A82E008");
  });
});

describe("pullIcsFeed", () => {
  const feed = { id: "work" };

  it("stores each occurrence once and rewrites nothing on the next run", async () => {
    const first = await pullIcsFeed(client, feed, weekly);
    expect(first).toMatchObject({ created: 3, updated: 0, deleted: 0 });
    expect([...table.values()].map((r) => r.startAt).sort()).toEqual(["2026-12-07T19:30:00.000Z", "2026-12-14T19:30:00.000Z", "2026-12-21T19:30:00.000Z"]);
    writes = 0;
    const again = await pullIcsFeed(client, feed, weekly, { force: true });
    expect(again).toMatchObject({ created: 0, updated: 0, deleted: 0, unchanged: 3 });
    expect(writes).toBe(0);
  });

  it("skips a run whose file and renames match the last one", async () => {
    const first = await pullIcsFeed(client, feed, weekly);
    const same = await pullIcsFeed(client, { ...feed, contentHash: first.contentHash }, weekly);
    expect(same.skipped).toBe(true);
    const renamed = await pullIcsFeed(client, { ...feed, contentHash: first.contentHash, titleOverrides: { "1eos92ei6d3bduoe3haf8rlh8g@google.com": "1:1 with Ana" } }, weekly);
    expect(renamed.skipped).toBeFalsy();
  });

  it("shows a meeting's rename on all its occurrences and keeps it", async () => {
    const overrides = JSON.stringify({ "1eos92ei6d3bduoe3haf8rlh8g@google.com": "1:1 with Ana" });
    await pullIcsFeed(client, { ...feed, titleOverrides: overrides }, weekly);
    expect([...table.values()].map((r) => r.title)).toEqual(["1:1 with Ana", "1:1 with Ana", "1:1 with Ana"]);
    writes = 0;
    await pullIcsFeed(client, { ...feed, titleOverrides: overrides }, weekly, { force: true });
    expect(writes).toBe(0);
    // Cleared: the calendar's own name comes back.
    await pullIcsFeed(client, feed, weekly, { force: true });
    expect([...table.values()].map((r) => r.title)).toEqual(["Busy", "Busy", "Busy"]);
  });

  it("removes an occurrence the calendar dropped", async () => {
    await pullIcsFeed(client, feed, weekly);
    const r = await pullIcsFeed(client, feed, ics(occurrence("14"), occurrence("21")), { force: true });
    expect(r).toMatchObject({ deleted: 1, total: 2 });
  });

  it("reports a write the data API refused instead of counting it", async () => {
    failCreates = true;
    await expect(pullIcsFeed(client, feed, weekly)).rejects.toThrow(/invalid value/);
  });
});
