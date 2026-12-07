import { describe, expect, it } from "vitest";
import {
  canLinkToICloud,
  canListICloud,
  defaultICloudCalendar,
  describeFeedSync,
  duplicateFeedRows,
  eventsFor,
  feedOwnerFields,
  feedOwnerLabel,
  feedOwnerValue,
  feedUsedFor,
  feedUsesOf,
  otherWriteNewFeeds,
  APP_ONLY,
  newEventsFeedFor,
  newEventTarget,
} from "./calendar-feeds";

const work = { id: "work", ownerMode: "PEOPLE", ownerPersonIds: ["gen"], uses: ["CALENDAR", "SUMMARY"] };
const family = { id: "family", ownerMode: null, ownerPersonIds: null, uses: null };
const shared = { id: "shared", ownerMode: "HOUSEHOLD", uses: [] };

describe("eventsFor", () => {
  const events = [
    { id: "native", feedId: null, assignedPersonIds: [] },
    { id: "busy", feedId: "work", assignedPersonIds: [] },
    { id: "busy-cris", feedId: "work", assignedPersonIds: ["cris"] },
    { id: "appt", feedId: "family", assignedPersonIds: [] },
    { id: "bbq", feedId: "shared", assignedPersonIds: null },
    { id: "orphan", feedId: "deleted-feed", assignedPersonIds: [] },
  ];

  it("leaves out feeds not used for that feature", () => {
    expect(eventsFor(events, [work, family, shared], "WEEK").map((e) => e.id)).toEqual(["native", "appt", "bbq", "orphan"]);
    expect(eventsFor(events, [work, family, shared], "CALENDAR").map((e) => e.id)).toEqual(["native", "busy", "busy-cris", "appt", "bbq", "orphan"]);
    expect(feedUsedFor({ id: "x", uses: [null] }, "AGENT")).toBe(true);
  });

  it("fills owners from the feed unless the event has its own", () => {
    const out = new Map(eventsFor(events, [work, family, shared], "CALENDAR").map((e) => [e.id, e]));
    expect(out.get("busy")).toMatchObject({ assignedPersonIds: ["gen"], feedOwned: true });
    expect(out.get("busy-cris")).toMatchObject({ assignedPersonIds: ["cris"], feedOwned: true });
    expect(out.get("appt")).toMatchObject({ assignedPersonIds: [], feedOwned: false }); // ASK: the planner asks
    expect(out.get("bbq")).toMatchObject({ assignedPersonIds: [], feedOwned: true }); // household, nobody asked
    expect(out.get("native")!.feedOwned).toBe(false);
  });

  it("treats PEOPLE with nobody picked as ASK", () => {
    const [e] = eventsFor([{ feedId: "f", assignedPersonIds: [] }], [{ id: "f", ownerMode: "PEOPLE", ownerPersonIds: [] }], "WEEK");
    expect(e.feedOwned).toBe(false);
  });
});

describe("duplicateFeedRows", () => {
  it("keeps one row per UID, preferring a hand-assigned one, then the oldest", () => {
    const rows = [
      { id: "a1", externalUid: "A", createdAt: "2026-11-12T10:00:00Z" },
      { id: "a2", externalUid: "A", createdAt: "2026-11-12T09:00:00Z" },
      { id: "a3", externalUid: "A", createdAt: "2026-11-12T11:00:00Z", assignedPersonIds: ["gen"] },
      { id: "b1", externalUid: "B", createdAt: "2026-11-12T10:00:00Z" },
      { id: "b2", externalUid: "B", createdAt: "2026-11-12T09:30:00Z" },
      { id: "c1", externalUid: "C" },
      { id: "native", externalUid: null },
    ];
    const { keep, extra } = duplicateFeedRows(rows);
    expect([...keep.values()].map((r) => r.id)).toEqual(["a3", "b2", "c1"]);
    expect(extra.map((r) => r.id).sort()).toEqual(["a1", "a2", "b1"]);
  });
});

describe("canLinkToICloud", () => {
  it("is only for iCloud subscriptions", () => {
    expect(canLinkToICloud({ url: "webcal://p68-caldav.icloud.com/published/2/MTA" })).toBe(true);
    expect(canLinkToICloud({ url: "https://p68-caldav.icloud.com/published/2/MTA" })).toBe(true);
    expect(canLinkToICloud({ url: "https://calendar.google.com/calendar/ical/x/basic.ics" })).toBe(false);
    expect(canLinkToICloud({ url: "https://evil-icloud.com/x" })).toBe(false);
    expect(canLinkToICloud({ url: "" })).toBe(false);
  });
});

describe("the feeds screens' helpers", () => {
  const people = [{ id: "gen", name: "Gennaro" }];
  it("maps the owner picker to and from the feed", () => {
    expect(feedOwnerValue(work)).toBe("gen");
    expect(feedOwnerValue(family)).toBe("ASK");
    expect(feedOwnerValue(shared)).toBe("HOUSEHOLD");
    expect(feedOwnerLabel(work, people)).toBe("Gennaro");
    expect(feedOwnerLabel(family, people)).toBe("Assign each event");
    expect(feedOwnerFields("gen")).toEqual({ ownerMode: "PEOPLE", ownerPersonIds: ["gen"] });
    expect(feedOwnerFields("HOUSEHOLD")).toEqual({ ownerMode: "HOUSEHOLD", ownerPersonIds: [] });
  });
  it("reads no saved uses as everywhere", () => {
    expect(feedUsesOf(family)).toEqual(["CALENDAR", "WEEK", "SUMMARY", "AGENT"]);
    expect(feedUsesOf(work)).toEqual(["CALENDAR", "SUMMARY"]);
  });
  it("keeps one feed taking new app events", () => {
    const feeds = [
      { id: "a", writeNewEvents: true },
      { id: "b", writeNewEvents: false },
      { id: "c", writeNewEvents: true },
    ];
    expect(otherWriteNewFeeds(feeds, "a").map((f) => f.id)).toEqual(["c"]);
  });
  it("preselects an iCloud calendar", () => {
    const cals = [
      { name: "Work", url: "u1", writable: true },
      { name: "Family", url: "u2", writable: true },
      { name: "Holidays", url: "u3", writable: false },
    ];
    expect(defaultICloudCalendar(cals, { name: "Family calendar" })).toBe("u2");
    expect(defaultICloudCalendar(cals, { name: "Family calendar", caldavUrl: "u1" })).toBe("u1");
    expect(defaultICloudCalendar(cals, { name: "Other" })).toBe("");
    expect(defaultICloudCalendar([cals[0], cals[2]], { name: "Other" })).toBe("u1");
  });
  it("asks iCloud only with a login", () => {
    expect(canListICloud(true, "", "")).toBe(true);
    expect(canListICloud(false, "me@icloud.com", "abcd-efgh-ijkl-mnop")).toBe(true);
    expect(canListICloud(false, "me@icloud.com", "short")).toBe(false);
  });
  it("describes a sync run", () => {
    expect(describeFeedSync({ feedCount: 2, created: 1, updated: 3, deleted: 0, errors: [] })).toEqual({
      ok: true,
      title: "Sync complete",
      detail: "2 feed(s); 1 new, 3 updated, 0 removed",
    });
    expect(describeFeedSync({ errors: ["Work: 404"] }).ok).toBe(false);
    expect(describeFeedSync(null, ["Unauthorized"]).detail).toBe("Unauthorized");
  });
});

describe("newEventsFeedFor / newEventTarget", () => {
  const family = { id: "fam", name: "Family", caldavUrl: "https://caldav/family/", writeNewEvents: true };
  const baby = { id: "baby", name: "Baby", caldavUrl: "https://caldav/baby/", newEventPersonIds: ["nicky"] };
  const work = { id: "work", name: "Work", caldavUrl: null, newEventPersonIds: ["gennaro"] }; // read-only: never a target
  const feeds = [family, baby, work];

  it("sends the baby's events to the Baby calendar", () => {
    expect(newEventsFeedFor(["nicky"], feeds)?.id).toBe("baby");
    expect(newEventTarget({ assignedPersonIds: ["nicky"] }, feeds)?.id).toBe("baby");
  });

  it("sends a parent's, a mix, the household's or nobody's to the general calendar", () => {
    expect(newEventsFeedFor(["gennaro"], feeds)?.id).toBe("fam");
    expect(newEventsFeedFor(["cristine", "gennaro"], feeds)?.id).toBe("fam");
    expect(newEventsFeedFor(["nicky", "cristine"], feeds)?.id).toBe("fam");
    expect(newEventsFeedFor([], feeds)?.id).toBe("fam");
    expect(newEventsFeedFor(null, feeds)?.id).toBe("fam");
  });

  it("lets a pick win over the people's default", () => {
    expect(newEventTarget({ pushToFeedId: "fam", assignedPersonIds: ["nicky"] }, feeds)?.id).toBe("fam");
    expect(newEventTarget({ pushToFeedId: APP_ONLY, assignedPersonIds: ["nicky"] }, feeds)).toBeNull();
  });

  it("skips a paused calendar and settles a person on two calendars by name", () => {
    expect(newEventsFeedFor(["nicky"], [family, { ...baby, active: false }])?.id).toBe("fam");
    const aBaby = { ...baby, id: "a", name: "A baby" };
    expect(newEventsFeedFor(["nicky"], [family, baby, aBaby])?.id).toBe("a");
    expect(newEventsFeedFor(["nicky"], [aBaby, baby, family])?.id).toBe("a");
  });
});
