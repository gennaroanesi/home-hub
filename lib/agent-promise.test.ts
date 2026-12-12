import { describe, expect, it } from "vitest";
import { onlyPromisesToAct } from "./agent-promise";

describe("onlyPromisesToAct", () => {
  it("catches a bare promise to look", () => {
    expect(onlyPromisesToAct("I'll check the trip checklists.")).toBe(true);
    expect(onlyPromisesToAct("Pulling up the pre-trip checklist now.")).toBe(true);
    expect(onlyPromisesToAct("Let me look at the calendar.")).toBe(true);
    expect(onlyPromisesToAct("Sure, I’ll take a look.")).toBe(true);
    expect(onlyPromisesToAct("On it!")).toBe(true);
  });
  it("leaves real answers and questions alone", () => {
    expect(onlyPromisesToAct("Done — 11 ticked.")).toBe(false);
    expect(onlyPromisesToAct("I'll add it — which list, Groceries or Costco?")).toBe(false);
    expect(onlyPromisesToAct("")).toBe(false);
    expect(onlyPromisesToAct(`I'll ${"explain ".repeat(40)}`)).toBe(false);
    expect(onlyPromisesToAct("The flight is at 1:00 PM. I'll remind you an hour before.")).toBe(false);
  });
});
