import { describe, expect, it } from "vitest";
import { scheduleMatches } from "./schedule-search";

describe("scheduleMatches", () => {
  const s = { description: "Rocket Mortgage", category: "Housing: Mortgage", matchPattern: "ROCKET", notes: null, amount: -2450.5 };
  it("every word must match somewhere, amounts included", () => {
    expect(scheduleMatches(s, "")).toBe(true);
    expect(scheduleMatches(s, "rocket housing")).toBe(true);
    expect(scheduleMatches(s, "$2,450")).toBe(true);
    expect(scheduleMatches(s, "rocket car")).toBe(false);
    expect(scheduleMatches(s, "chase", ["Chase checking"])).toBe(true);
  });
});

import { NO_SCHEDULE_FILTERS, scheduleFilterMatches } from "./schedule-search";

describe("scheduleFilterMatches", () => {
  const s = { type: "EXPENSE", category: "Housing: Mortgage", accountId: "chk", toAccountId: null, autopay: false };
  it("each filter narrows; a parent category covers its children", () => {
    expect(scheduleFilterMatches(s, NO_SCHEDULE_FILTERS, "household")).toBe(true);
    expect(scheduleFilterMatches(s, { ...NO_SCHEDULE_FILTERS, cats: ["Housing"] }, "household")).toBe(true);
    expect(scheduleFilterMatches(s, { ...NO_SCHEDULE_FILTERS, cats: ["Car"] }, "household")).toBe(false);
    expect(scheduleFilterMatches(s, { ...NO_SCHEDULE_FILTERS, ledger: "g" }, "household")).toBe(false);
    expect(scheduleFilterMatches(s, { ...NO_SCHEDULE_FILTERS, accounts: ["chk"], pays: "manual", types: ["EXPENSE"] }, "household")).toBe(true);
    expect(scheduleFilterMatches(s, { ...NO_SCHEDULE_FILTERS, pays: "auto" }, "household")).toBe(false);
  });
});

import { scheduledHref } from "./schedule-search";

describe("scheduledHref", () => {
  it("links a budget line to its budget, categories and spending", () => {
    expect(scheduledHref("p1", ["Travel", "Baby: Gear"])).toBe("/finance/scheduled?ledger=p1&cat=Travel%2CBaby%3A+Gear&type=EXPENSE");
    expect(scheduledHref(null, [])).toBe("/finance/scheduled?ledger=household&type=EXPENSE");
    expect(scheduledHref(null, ["Travel"], { anyBudget: true })).toBe("/finance/scheduled?cat=Travel&type=EXPENSE");
  });
});
