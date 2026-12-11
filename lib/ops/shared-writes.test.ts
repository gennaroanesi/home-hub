import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { runOp } from "./registry";

/* eslint-disable @typescript-eslint/no-explicit-any */

// In-memory tables: list (eq / contains / between), get, create, update, delete; mutations are recorded.
function fakeCtx(seed: Record<string, any[]>, via: OpContext["actor"]["via"] = "web") {
  const tables: Record<string, Map<string, any>> = {};
  const table = (name: string) => (tables[name] ??= new Map());
  for (const [name, rows] of Object.entries(seed)) for (const r of rows) table(name).set(r.id, { ...r });
  let n = 0;
  const cond = (v: any, c: any) =>
    "eq" in c ? v === c.eq : "between" in c ? v >= c.between[0] && v <= c.between[1] : (v ?? []).includes(c.contains);
  const match = (row: any, filter: Record<string, any> = {}) => Object.entries(filter).every(([k, c]) => cond(row[k], c));
  const models = new Proxy({} as Record<string, any>, {
    get: (_, name: string) => ({
      async list({ filter }: { filter?: any } = {}) {
        return { data: [...table(name).values()].filter((r) => match(r, filter)), nextToken: null };
      },
      async get({ id }: { id: string }) {
        return { data: table(name).get(id) ?? null };
      },
      async create(row: any) {
        const saved = { id: `${name}-${++n}`, ...row };
        table(name).set(saved.id, saved);
        return { data: saved };
      },
      async update(patch: any) {
        const next = { ...table(name).get(patch.id), ...patch };
        table(name).set(patch.id, next);
        return { data: next };
      },
      async delete({ id }: { id: string }) {
        table(name).delete(id);
        return { data: { id } };
      },
    }),
  });
  const calls: any[] = [];
  const deletedFiles: string[] = [];
  const ctx: OpContext = {
    client: { models, mutations: { taskOccurrenceAction: async (a: any) => (calls.push(a), { data: { ok: true } }) } },
    storage: { storeFromUrl: async () => "", copyUpload: async () => "", deleteObject: async (k) => void deletedFiles.push(k) },
    actor: { via, username: "gennaro" },
  };
  const rows = (name: string) => [...table(name).values()];
  return { ctx, tables, rows, calls, deletedFiles };
}

const household = [
  { id: "g", name: "Gennaro", cognitoUsername: "gennaro", groups: ["home-users"], features: ["WORK", "FINANCE", "WARDROBE", "CHORES", "BOTH"] },
  { id: "c", name: "Cristine", cognitoUsername: "cristine", groups: ["home-users"], features: ["WORK", "FINANCE", "WARDROBE", "CHORES", "BOTH"] },
  { id: "b", name: "Baby", groups: ["home-users"], features: ["CARE"] },
];

describe("task ops", () => {
  it("'both' means the adults; a baby picked by name is refused", async () => {
    const f = fakeCtx({ homePerson: household });
    const ok: any = await runOp(f.ctx, "create_task", { title: "Filters", assignedPeople: ["both"] });
    expect(ok.result.task.assignedPersonIds.sort()).toEqual(["c", "g"]);
    expect(f.rows("homeTask")[0].createdBy).toBe("ui");
    const bad: any = await runOp(f.ctx, "create_task", { title: "Nap", assignedPeople: ["Baby"] });
    expect(bad.error).toMatch(/doesn't take chores/);
    expect(((await runOp(f.ctx, "create_task", { title: "X", assignedPeople: ["Nobody"] })) as any).error).toMatch(/No one called/);
  });

  it("moving a repeating task's date moves its occurrence; an unmoved one doesn't", async () => {
    const f = fakeCtx({ homePerson: household, homeTask: [{ id: "t1", title: "Filters", recurrence: "RRULE:FREQ=MONTHLY", dueDate: "2026-12-10T15:00:00.000Z" }] });
    await runOp(f.ctx, "update_task", { taskId: "t1", title: "Air filters" });
    expect(f.calls).toEqual([]);
    await runOp(f.ctx, "update_task", { taskId: "t1", dueDate: "2026-12-12T15:00:00.000Z" });
    expect(f.calls).toEqual([{ action: "RESCHEDULE", taskId: "t1", scheduledFor: "2026-12-12T15:00:00.000Z" }]);
  });

  it("done: a repeating task completes its occurrence by the caller; a one-off is marked and reopened", async () => {
    const f = fakeCtx({
      homePerson: household,
      homeTask: [{ id: "r", title: "Trash", recurrence: "RRULE:FREQ=WEEKLY" }, { id: "o", title: "Call plumber", isCompleted: false }],
    });
    await runOp(f.ctx, "complete_task", { taskId: "r" });
    expect(f.calls).toEqual([{ action: "COMPLETE", taskId: "r", byPersonId: "g" }]);
    const done: any = await runOp(f.ctx, "complete_task", { taskId: "o" });
    expect(done.result).toMatchObject({ title: "Task completed", task: { isCompleted: true } });
    const reopened: any = await runOp(f.ctx, "complete_task", { taskId: "o", done: false });
    expect(reopened.result).toMatchObject({ title: "Task reopened", task: { isCompleted: false } });
  });
});

describe("event ops", () => {
  it("checks the dates and the trip", async () => {
    const f = fakeCtx({ homePerson: household });
    expect(((await runOp(f.ctx, "create_event", { title: "Dinner", startAt: "2026-12-10T19:00:00Z", endAt: "2026-12-10T18:00:00Z" })) as any).error).toMatch(/before the start/);
    expect(((await runOp(f.ctx, "create_event", { title: "Dinner", startAt: "nope" })) as any).error).toMatch(/isn't a date/);
    expect(((await runOp(f.ctx, "create_event", { title: "Dinner", startAt: "2026-12-10T19:00:00Z", tripId: "t9" })) as any).error).toMatch(/No trip/);
    const ok: any = await runOp(f.ctx, "create_event", { title: "Dinner", startAt: "2026-12-10T19:00:00Z", location: "Uchi", assignedPeople: ["Cristine"] });
    expect(ok.result.event).toMatchObject({ title: "Dinner", assignedPersonIds: ["c"] });
    expect(f.rows("homeCalendarEvent")[0].location).toEqual({ city: "Uchi" });
  });

  it("a read-only feed's event keeps its details but can be assigned", async () => {
    const f = fakeCtx({
      homePerson: household,
      homeCalendarFeed: [{ id: "f1", name: "School" }],
      homeCalendarEvent: [{ id: "e1", title: "Holiday", startAt: "2026-12-21T00:00:00.000Z", isAllDay: true, feedId: "f1", externalUid: "h@school" }],
    });
    expect(((await runOp(f.ctx, "update_event", { eventId: "e1", startAt: "2026-12-22T00:00:00.000Z" })) as any).error).toMatch(/read-only calendar "School"/);
    const ok: any = await runOp(f.ctx, "update_event", { eventId: "e1", title: "Holiday", assignedPersonIds: ["g"] });
    expect(ok.result.event).toMatchObject({ title: "Holiday", assignedPersonIds: ["g"] });
  });

  it("renaming a read-only feed's event renames its meeting, all occurrences, and keeps it on the feed", async () => {
    const uid = "abc_R20261130T193000@google.com";
    const f = fakeCtx({
      homePerson: household,
      homeCalendarFeed: [{ id: "w", name: "Work" }],
      homeCalendarEvent: [
        { id: "e1", title: "Busy", startAt: "2026-12-07T19:30:00.000Z", feedId: "w", externalUid: `${uid}#2026-12-07T19:30:00.000Z` },
        { id: "e2", title: "Busy", startAt: "2026-12-14T19:30:00.000Z", feedId: "w", externalUid: `${uid}#2026-12-14T19:30:00.000Z` },
        { id: "e3", title: "Busy", startAt: "2026-12-08T16:00:00.000Z", feedId: "w", externalUid: "other@google.com" },
      ],
    });
    const ok: any = await runOp(f.ctx, "update_event", { eventId: "e1", title: "1:1 with Ana" });
    expect(ok.error).toBeUndefined();
    expect(f.rows("homeCalendarEvent").map((r: any) => r.title)).toEqual(["1:1 with Ana", "1:1 with Ana", "Busy"]);
    expect(JSON.parse(f.rows("homeCalendarFeed")[0].titleOverrides)).toEqual({ "abc@google.com": "1:1 with Ana" });
    await runOp(f.ctx, "update_event", { eventId: "e2", title: "" });
    expect(JSON.parse(f.rows("homeCalendarFeed")[0].titleOverrides)).toEqual({});
  });

  it("refuses an empty title on an app event", async () => {
    const f = fakeCtx({ homeCalendarEvent: [{ id: "e1", title: "Dinner", startAt: "2026-12-10T19:00:00.000Z" }] });
    expect(((await runOp(f.ctx, "update_event", { eventId: "e1", title: "" })) as any).error).toMatch(/needs a title/);
  });

  it("reminderMinutes makes, moves and removes one reminder", async () => {
    const f = fakeCtx({ homePerson: household });
    const made: any = await runOp(f.ctx, "create_event", { title: "OB visit", startAt: "2026-12-10T15:00:00Z", assignedPersonIds: ["c"], reminderMinutes: 60 });
    expect(made.error).toBeUndefined();
    const id = made.result.event.id;
    expect(f.rows("homeReminder")).toHaveLength(1);
    expect(f.rows("homeReminder")[0]).toMatchObject({ kind: "event", parentId: id, scheduledAt: "2026-12-10T14:00:00.000Z" });
    await runOp(f.ctx, "update_event", { eventId: id, reminderMinutes: 30 });
    expect(f.rows("homeReminder")).toHaveLength(1);
    expect(f.rows("homeReminder")[0].scheduledAt).toBe("2026-12-10T14:30:00.000Z");
    await runOp(f.ctx, "update_event", { eventId: id, reminderMinutes: null });
    expect(f.rows("homeReminder")).toHaveLength(0);
  });
});

describe("trip leg / reservation ops", () => {
  it("keeps wall-clock times and merges locations", async () => {
    const f = fakeCtx({ homeTrip: [{ id: "t1", name: "Rome" }], homeTripLeg: [{ id: "l0", tripId: "t1", sortOrder: 4 }] });
    const made: any = await runOp(f.ctx, "create_trip_leg", {
      tripId: "t1",
      mode: "COMMERCIAL_FLIGHT",
      departAt: "2026-07-02T16:22",
      toLocation: { city: "Rome", country: "Italy", airportCode: "FCO" },
    });
    const leg = f.tables.homeTripLeg.get(made.result.legId);
    expect(leg).toMatchObject({ departAt: "2026-07-02T16:22:00.000Z", sortOrder: 5 });
    await runOp(f.ctx, "update_trip_leg", { legId: leg.id, toLocation: { city: "Roma", latitude: 41.9 } });
    expect(f.tables.homeTripLeg.get(leg.id).toLocation).toEqual({ city: "Roma", country: "Italy", airportCode: "FCO", latitude: 41.9 });
    expect(((await runOp(f.ctx, "update_trip_leg", { legId: leg.id, arriveAt: "July 2" })) as any).error).toMatch(/should look like/);
  });

  it("delete takes what hangs off the reservation", async () => {
    const f = fakeCtx({
      homeTripReservation: [{ id: "r1", tripId: "t1", name: "Hotel" }],
      homeAttachment: [{ id: "a1", parentId: "r1", s3Key: "home/attachments/RES/r1/c.pdf" }],
      homeReminder: [{ id: "x", parentId: "r1" }],
    });
    await runOp(f.ctx, "delete_trip_reservation", { reservationId: "r1" });
    expect(f.rows("homeTripReservation")).toEqual([]);
    expect(f.rows("homeReminder")).toEqual([]);
    expect(f.deletedFiles).toEqual(["home/attachments/RES/r1/c.pdf"]);
  });
});

describe("set_day_status", () => {
  it("keeps care statuses for people with care, and a day with notes", async () => {
    const f = fakeCtx({ homePerson: household });
    expect(((await runOp(f.ctx, "set_day_status", { personId: "g", dates: ["2026-12-07"], status: "DAYCARE" })) as any).error).toMatch(/doesn't have care/);
    expect(((await runOp(f.ctx, "set_day_status", { personId: "b", dates: ["2026-12-07"], status: "WORKING_OFFICE" })) as any).error).toMatch(/takes care statuses/);
    await runOp(f.ctx, "set_day_status", { personId: "g", dates: ["2026-12-07"], status: "WORKING_OFFICE", notes: "Late meeting" });
    await runOp(f.ctx, "set_day_status", { personId: "g", dates: ["2026-12-07"], status: null });
    expect(f.rows("homeCalendarDay")).toMatchObject([{ date: "2026-12-07", status: null, notes: "Late meeting" }]);
    await runOp(f.ctx, "set_day_status", { personId: "g", dates: ["2026-12-07"], notes: null });
    expect(f.rows("homeCalendarDay")).toEqual([]);
  });
});

describe("delete_attachment", () => {
  it("deletes the file unless another attachment uses it", async () => {
    const f = fakeCtx({
      homeAttachment: [
        { id: "a1", parentId: "x", s3Key: "home/attachments/shared.pdf", filename: "a.pdf" },
        { id: "a2", parentId: "y", s3Key: "home/attachments/shared.pdf" },
      ],
    });
    expect(((await runOp(f.ctx, "delete_attachment", { attachmentId: "a1" })) as any).result.fileDeleted).toBe(false);
    expect(((await runOp(f.ctx, "delete_attachment", { attachmentId: "a2" })) as any).result.fileDeleted).toBe(true);
    expect(f.deletedFiles).toEqual(["home/attachments/shared.pdf"]);
  });
});

describe("delete_wardrobe_item", () => {
  it("takes it out of looks and trip plans and deletes photos no other piece shows", async () => {
    const f = fakeCtx({
      homeWardrobeItem: [
        { id: "w1", ownerPersonId: "g", name: "Polo", imageKeys: ["home/wardrobe/a.jpg", "home/wardrobe/shared.jpg"] },
        { id: "w2", ownerPersonId: "g", name: "Copy", imageKeys: ["home/wardrobe/shared.jpg"] },
      ],
      homeWardrobeLook: [{ id: "l1", ownerPersonId: "g", itemIds: ["w1", "w2", "w3"] }],
      homeWardrobeTripPlan: [{ id: "p1", personId: "g", packItemIds: ["w1", "w2"], pickedItemIds: ["w1"], pickedCopies: '{"w1":2}' }],
    });
    const out: any = await runOp(f.ctx, "delete_wardrobe_item", { itemId: "w1" });
    expect(out.result).toMatchObject({ looksChanged: 1, photosDeleted: 1 });
    expect(f.deletedFiles).toEqual(["home/wardrobe/a.jpg"]);
    expect(f.tables.homeWardrobeLook.get("l1").itemIds).toEqual(["w2", "w3"]);
    expect(f.tables.homeWardrobeTripPlan.get("p1")).toMatchObject({ packItemIds: ["w2"], pickedItemIds: [], pickedCopies: "{}" });
  });
});

describe("set_album_photos", () => {
  it("adds once, removes, and clears a removed cover", async () => {
    const f = fakeCtx({ homeAlbum: [{ id: "al", coverPhotoId: "p1" }], homeAlbumPhoto: [{ id: "j1", albumId: "al", photoId: "p1" }] });
    const out: any = await runOp(f.ctx, "set_album_photos", { albumId: "al", add: ["p1", "p2"], remove: ["p1"] });
    expect(out.result).toEqual({ added: 1, removed: 1, coverCleared: true });
    expect(f.rows("homeAlbumPhoto").map((j) => j.photoId)).toEqual(["p2"]);
    expect(f.tables.homeAlbum.get("al").coverPhotoId).toBeNull();
  });
});

describe("finance deletes", () => {
  it("a transaction takes its invoice links and the sync's loan payment; a hand-entered one keeps its row", async () => {
    const f = fakeCtx({
      homeFinanceTransaction: [{ id: "t1", description: "ROCKET MORTGAGE" }],
      homeInvoiceLink: [{ id: "il", invoiceId: "i1", transactionId: "t1" }],
      homeFinanceLoanPayment: [{ id: "lp1", transactionId: "t1", source: "BANK" }, { id: "lp2", transactionId: "t1", source: "MANUAL" }],
    });
    const out: any = await runOp(f.ctx, "delete_finance_transaction", { transactionId: "t1" });
    expect(out.result).toMatchObject({ invoiceLinksRemoved: 1, loanPaymentsRemoved: 1 });
    expect(f.rows("homeFinanceLoanPayment")).toEqual([{ id: "lp2", transactionId: null, source: "MANUAL" }]);
  });

  it("a spend group untags transactions (back in the budget), schedules and invoices", async () => {
    const f = fakeCtx({
      homeFinanceSpendGroup: [{ id: "g1", name: "Wedding", keepOutOfBudget: true }],
      homeFinanceTransaction: [{ id: "t1", spendGroupId: "g1", outOfBudget: true }],
      homeFinanceRecurring: [{ id: "r1", spendGroupId: "g1" }],
      homeInvoice: [{ id: "i1", spendGroupId: "g1" }],
    });
    expect(((await runOp(f.ctx, "delete_finance_spend_group", { spendGroupId: "g1" })) as any).result.untagged).toBe(3);
    expect(f.tables.homeFinanceTransaction.get("t1")).toMatchObject({ spendGroupId: null, outOfBudget: null });
    expect(f.tables.homeInvoice.get("i1").spendGroupId).toBeNull();
  });
});

describe("add_shopping_item", () => {
  it("goes at the end of the default list, once", async () => {
    const f = fakeCtx({
      homeShoppingList: [{ id: "hd", name: "Home Depot" }, { id: "sm", name: "Supermarket" }],
      homeShoppingItem: [{ id: "x", listId: "sm", name: "Eggs", isChecked: false, sortOrder: 3 }],
    });
    const added: any = await runOp(f.ctx, "add_shopping_item", { name: "Olive oil" });
    expect(added.result).toMatchObject({ listName: "Supermarket", alreadyOnList: false });
    expect(f.tables.homeShoppingItem.get(added.result.itemId)).toMatchObject({ sortOrder: 4, addedBy: "ui" });
    expect(((await runOp(f.ctx, "add_shopping_item", { listId: "sm", name: "eggs" })) as any).result.alreadyOnList).toBe(true);
  });
});

describe("delete_conversation", () => {
  it("takes its messages", async () => {
    const f = fakeCtx({ homeConversation: [{ id: "c1" }], homeAgentMessage: [{ id: "m1", conversationId: "c1" }, { id: "m2", conversationId: "c2" }] });
    expect(((await runOp(f.ctx, "delete_conversation", { conversationId: "c1" })) as any).result.messagesDeleted).toBe(1);
    expect(f.rows("homeAgentMessage").map((m) => m.id)).toEqual(["m2"]);
  });
});

describe("add_finance_transaction", () => {
  it("refuses a SimpleFIN account; the rules categorize, and a picked spend group carries keep-out", async () => {
    const f = fakeCtx({
      homeFinanceAccount: [
        { id: "bank", name: "Checking", simplefinAccountId: "sf1" },
        { id: "heb", name: "H-E-B card" },
      ],
      homeFinanceCategoryRule: [{ id: "r1", pattern: "H-E-B", category: "Groceries", active: true, sortOrder: 1 }],
      homeFinanceSpendGroup: [{ id: "trip", name: "Rome", keepOutOfBudget: true }],
    });
    const refused: any = await runOp(f.ctx, "add_finance_transaction", { accountId: "bank", type: "EXPENSE", amount: 10, date: "2026-12-01" });
    expect(refused.error).toMatch(/syncs from SimpleFIN/);
    const ok: any = await runOp(f.ctx, "add_finance_transaction", { accountId: "heb", type: "EXPENSE", amount: 42.5, date: "2026-12-01", description: "H-E-B #12" });
    expect(ok.result.category).toBe("Groceries");
    expect(f.tables.homeFinanceTransaction.get(ok.result.transactionId)).toMatchObject({ amount: -42.5, categorySource: "RULE", status: "POSTED" });
    const grouped: any = await runOp(f.ctx, "add_finance_transaction", { accountId: "heb", type: "EXPENSE", amount: 5, date: "2026-12-02", category: "Food", spendGroupId: "trip" });
    expect(f.tables.homeFinanceTransaction.get(grouped.result.transactionId)).toMatchObject({ category: "Food", categorySource: "MANUAL", outOfBudget: true });
  });
});

describe("finance rule ops", () => {
  it("adds at the top, checks the budget and accounts, moves and deletes", async () => {
    const f = fakeCtx({
      homePerson: household,
      homeFinanceAccount: [{ id: "a1", name: "Joint" }],
      homeFinanceCategoryRule: [{ id: "r1", pattern: "UBER", category: "Transport", active: true, sortOrder: 100 }],
    });
    expect(((await runOp(f.ctx, "save_finance_rule", { pattern: "X", category: "Fun", ledger: "nobody" })) as any).error).toMatch(/household/);
    expect(((await runOp(f.ctx, "save_finance_rule", { pattern: "X", category: "Fun", accountIds: ["zz"] })) as any).error).toMatch(/No account zz/);
    const made: any = await runOp(f.ctx, "save_finance_rule", { pattern: "NETFLIX", category: "Subscriptions", ledger: "household", accountIds: ["a1"] });
    const rule = f.tables.homeFinanceCategoryRule.get(made.result.rule.id);
    expect(rule.sortOrder).toBeLessThan(100);
    expect(rule).toMatchObject({ ledger: "household", accountIds: ["a1"], active: true });
    await runOp(f.ctx, "move_finance_rule", { ruleId: rule.id, direction: "down" });
    const order = f.rows("homeFinanceCategoryRule").sort((a, b) => a.sortOrder - b.sortOrder).map((r) => r.id);
    expect(order).toEqual(["r1", rule.id]);
    await runOp(f.ctx, "delete_finance_rule", { ruleId: "r1" });
    expect(f.rows("homeFinanceCategoryRule").map((r) => r.id)).toEqual([rule.id]);
    expect(((await runOp(f.ctx, "copy_default_finance_rules", {})) as any).error).toMatch(/already/);
  });
});

describe("checklist ops", () => {
  it("creates, adds items last in their section, toggles and removes in batches", async () => {
    const f = fakeCtx({ homeTrip: [{ id: "t1", name: "Rome" }] });
    const made: any = await runOp(f.ctx, "manage_checklist", { action: "create", entityType: "TRIP", entityId: "t1", name: "Packing" });
    const id = made.result.checklistId;
    await runOp(f.ctx, "manage_checklist_items", { action: "add", checklistId: id, items: [{ text: "Passport", section: "Docs" }, { text: "Socks", section: "Clothes" }] });
    await runOp(f.ctx, "manage_checklist_items", { action: "add", checklistId: id, text: "Visa", section: "Docs" });
    const items = f.rows("homeChecklistItem");
    const passport = items.find((i) => i.text === "Passport");
    const visa = items.find((i) => i.text === "Visa");
    expect(visa.sortOrder).toBeGreaterThan(passport.sortOrder);
    const t: any = await runOp(f.ctx, "manage_checklist_items", { action: "toggle", checklistId: id, items: [{ itemId: passport.id }, { itemId: visa.id, done: false }] });
    expect(t.result.changed.map((c: any) => c.isDone)).toEqual([true, false]);
    expect(f.tables.homeChecklistItem.get(passport.id).doneAt).toBeTruthy();
    expect(((await runOp(f.ctx, "manage_checklist_items", { action: "toggle", checklistId: id, itemId: "nope" })) as any).error).toMatch(/No item nope/);
    await runOp(f.ctx, "manage_checklist_items", { action: "remove", checklistId: id, items: [{ itemId: passport.id }, { itemId: visa.id }] });
    expect(f.rows("homeChecklistItem").map((i) => i.text)).toEqual(["Socks"]);
  });

  it("lists a checklist's items by section, in the order the screen shows them", async () => {
    const f = fakeCtx({
      homeChecklist: [{ id: "c1", name: "Carry-on", entityType: "TRIP", entityId: "t1" }],
      homeChecklistItem: [
        { id: "i1", checklistId: "c1", text: "Charger", section: null, sortOrder: 5, isDone: false },
        { id: "i2", checklistId: "c1", text: "Tee", section: "Wearing", sortOrder: 1, isDone: true, doneAt: "2026-12-10T10:00:00Z" },
        { id: "i3", checklistId: "c1", text: "Jeans", section: "Wearing", sortOrder: 2, isDone: false },
        { id: "i4", checklistId: "c1", text: "Toothbrush", section: "Toiletries", sortOrder: 3, isDone: false },
      ],
    });
    const out: any = await runOp(f.ctx, "list_checklists", { entityId: "t1" });
    const [cl] = out.result.checklists;
    expect(cl.sections.map((s: any) => [s.section, s.items.map((i: any) => i.text)])).toEqual([
      [null, ["Charger"]],
      ["Wearing", ["Tee", "Jeans"]],
      ["Toiletries", ["Toothbrush"]],
    ]);
    expect(cl.items.map((i: any) => i.section)).toEqual([null, "Wearing", "Wearing", "Toiletries"]);
    expect(cl).toMatchObject({ done: 1, total: 4 });
  });

  it("moves items to another checklist in one call, last in their section there, done state kept", async () => {
    const f = fakeCtx({
      homeChecklist: [
        { id: "c1", name: "Carry-on", entityType: "TRIP", entityId: "t1" },
        { id: "c2", name: "Before trip", entityType: "TRIP", entityId: "t1" },
      ],
      homeChecklistItem: [
        { id: "i1", checklistId: "c1", text: "Tee", section: "Wearing", sortOrder: 1, isDone: true },
        { id: "i2", checklistId: "c1", text: "Jeans", section: "Wearing", sortOrder: 2, isDone: false },
        { id: "i3", checklistId: "c1", text: "Charger", section: null, sortOrder: 3, isDone: false },
        { id: "j1", checklistId: "c2", text: "Water plants", section: null, sortOrder: 0, isDone: false },
        { id: "j2", checklistId: "c2", text: "Shoes", section: "Wearing on travel day", sortOrder: 4, isDone: false },
      ],
    });
    const out: any = await runOp(f.ctx, "manage_checklist_items", {
      action: "move",
      checklistId: "c1",
      toChecklistId: "c2",
      section: "Wearing on travel day",
      items: [{ itemId: "i1" }, { itemId: "i2" }],
    });
    expect(out.result.changed).toHaveLength(2);
    const before: any = await runOp(f.ctx, "list_checklists", { checklistId: "c2" });
    expect(before.result.checklists[0].sections.map((s: any) => [s.section, s.items.map((i: any) => [i.text, i.isDone])])).toEqual([
      [null, [["Water plants", false]]],
      ["Wearing on travel day", [["Shoes", false], ["Tee", true], ["Jeans", false]]],
    ]);
    const carry: any = await runOp(f.ctx, "list_checklists", { checklistId: "c1" });
    expect(carry.result.checklists[0].items.map((i: any) => i.text)).toEqual(["Charger"]);
    // Within one list, several at once.
    await runOp(f.ctx, "manage_checklist_items", { action: "move", checklistId: "c2", items: [{ itemId: "i1", section: null }, { itemId: "i2", section: null }] });
    expect(f.tables.homeChecklistItem.get("i2").sortOrder).toBeGreaterThan(f.tables.homeChecklistItem.get("i1").sortOrder);
  });

  it("archives, and only a template is added to every trip", async () => {
    const f = fakeCtx({ homeChecklist: [{ id: "c1", name: "Packing", entityType: "TRIP", entityId: "t1" }] });
    await runOp(f.ctx, "manage_checklist", { action: "archive", checklistId: "c1" });
    expect(f.tables.homeChecklist.get("c1").archivedAt).toBeTruthy();
    expect(((await runOp(f.ctx, "manage_checklist", { action: "set_auto_attach", checklistId: "c1" })) as any).error).toMatch(/Only a template/);
  });
});

describe("shopping edit ops", () => {
  it("creates lists last, archives by name, checks and clears items", async () => {
    const f = fakeCtx({
      homeShoppingList: [{ id: "s", name: "Supermarket", sortOrder: 3 }],
      homeShoppingItem: [
        { id: "i1", listId: "s", name: "Milk", isChecked: false },
        { id: "i2", listId: "s", name: "Eggs", isChecked: false },
      ],
    });
    const made: any = await runOp(f.ctx, "create_shopping_list", { name: "Home Depot", emoji: "🔨" });
    expect(f.tables.homeShoppingList.get(made.result.listId).sortOrder).toBe(4);
    await runOp(f.ctx, "archive_shopping_list", { listName: "home dep" });
    expect(f.tables.homeShoppingList.get(made.result.listId)).toMatchObject({ isArchived: true });
    expect(((await runOp(f.ctx, "archive_shopping_list", { listName: "home dep" })) as any).error).toMatch(/No active list/);
    await runOp(f.ctx, "unarchive_shopping_list", { listName: "Home Depot" });
    expect(f.tables.homeShoppingList.get(made.result.listId)).toMatchObject({ isArchived: false, archivedAt: null });
    await runOp(f.ctx, "check_shopping_item", { itemId: "i1" });
    expect(f.tables.homeShoppingItem.get("i1").checkedAt).toBeTruthy();
    await runOp(f.ctx, "update_shopping_item", { itemId: "i2", quantity: "12", notes: "" });
    expect(f.tables.homeShoppingItem.get("i2")).toMatchObject({ quantity: "12", notes: null });
    await runOp(f.ctx, "delete_shopping_item", { itemIds: ["i1", "i2"] });
    expect(f.rows("homeShoppingItem")).toHaveLength(0);
  });
});

describe("delete_business", () => {
  it("deletes the business and its notes", async () => {
    const f = fakeCtx({
      homeBusiness: [{ id: "b1", name: "Plumber" }],
      homeNote: [{ id: "n1", parentType: "BUSINESS", parentId: "b1", content: "x" }],
    });
    const r: any = await runOp(f.ctx, "delete_business", { businessId: "b1" });
    expect(r.error).toBeUndefined();
    expect(f.rows("homeBusiness")).toHaveLength(0);
  });
});

describe("inventory receipts", () => {
  it("links an invoice the caller can see, lists the item on it, and unlinks on delete", async () => {
    const f = fakeCtx({
      homePerson: household,
      homeInventoryCategory: [{ id: "cat", name: "Electronics" }],
      homeInventoryItem: [{ id: "tv", name: "TV", status: "OWNED", categoryId: "cat" }],
      homeInvoice: [
        { id: "inv1", vendor: "Best Buy", total: 999, s3KeyPdf: "k1" },
        { id: "secret", vendor: "Jeweler", private: true, ownerPersonIds: ["c"], s3KeyPdf: "k2" },
      ],
    });
    const hidden: any = await runOp(f.ctx, "manage_inventory_item", { action: "update", itemId: "tv", invoiceId: "secret" });
    expect(hidden.error).toMatch(/No invoice secret/);
    const ok: any = await runOp(f.ctx, "manage_inventory_item", { action: "update", itemId: "tv", invoiceId: "inv1" });
    expect(ok.error).toBeUndefined();
    expect(ok.result.item.invoiceId).toBe("inv1");
    const inv: any = await runOp(f.ctx, "list_invoices", { invoiceId: "inv1" });
    expect(inv.result.invoices[0].inventoryItems).toEqual([{ id: "tv", name: "TV" }]);
    await runOp(f.ctx, "delete_invoice", { invoiceId: "inv1" });
    expect(f.tables.homeInventoryItem.get("tv").invoiceId).toBeNull();
  });
});

describe("list_inventory pages", () => {
  const seed = () => ({
    homePerson: household,
    homeInventoryCategory: [
      { id: "kit", name: "Kitchen", sortOrder: 2 },
      { id: "cam", name: "Cameras", sortOrder: 1 },
    ],
    homeInventoryItem: [
      { id: "a", name: "Pan", status: "OWNED", categoryId: "kit", pricePaid: 40, quantity: 2, acquiredVia: "PURCHASED" },
      { id: "b", name: "Knife", status: "OWNED", categoryId: "kit", pricePaid: 100 },
      { id: "c", name: "Lens", status: "OWNED", categoryId: "cam", pricePaid: 500, acquiredVia: "GIFT" },
      { id: "d", name: "Tripod", status: "SOLD", categoryId: "cam" },
      { id: "e", name: "Box", status: "OWNED" },
    ],
  });

  it("pages in category tree order, with totals for every match", async () => {
    const f = fakeCtx(seed());
    const p1: any = await runOp(f.ctx, "list_inventory", { status: "OWNED", limit: 2 });
    expect(p1.result.items.map((i: any) => i.name)).toEqual(["Lens", "Knife"]);
    expect(p1.result).toMatchObject({ count: 4, nextOffset: 2, spent: 180, categoryCounts: { cam: 1, kit: 2, none: 1 } });
    const p2: any = await runOp(f.ctx, "list_inventory", { status: "OWNED", limit: 2, offset: 2 });
    expect(p2.result.items.map((i: any) => i.name)).toEqual(["Pan", "Box"]);
    expect(p2.result.nextOffset).toBeNull();
    const past: any = await runOp(f.ctx, "list_inventory", { status: "PAST" });
    expect(past.result.items.map((i: any) => i.name)).toEqual(["Tripod"]);
  });

  it("names: every item, small", async () => {
    const f = fakeCtx(seed());
    const r: any = await runOp(f.ctx, "list_inventory_names", {});
    expect(r.result.items).toHaveLength(5);
    expect(r.result.items[0]).toEqual({ id: "e", name: "Box", categoryId: null, category: null, parentItemId: null, status: "OWNED" });
  });
});
