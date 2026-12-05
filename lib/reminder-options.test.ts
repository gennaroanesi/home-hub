import { describe, expect, it } from "vitest";
import { describeOptions, fullOptionsPatch, mergeReminderOptions, moneyOptions, parseReminderOptions, sectionOn, weekOptions } from "./reminder-options";

describe("reminder options", () => {
  it("reads stored JSON (string or object) and falls back to defaults", () => {
    expect(parseReminderOptions(null)).toEqual({});
    expect(parseReminderOptions("not json")).toEqual({});
    expect(parseReminderOptions('{"sections":{"weather":false}}')).toEqual({ sections: { weather: false } });
    expect(parseReminderOptions({ money: { lowWithinDays: 500 } })).toEqual({});
    const o = parseReminderOptions({ sections: { weather: false }, money: { personal: false, lowWithinDays: 7 } });
    expect(sectionOn(o, "weather")).toBe(false);
    expect(sectionOn(o, "home")).toBe(true);
    expect(moneyOptions(o)).toMatchObject({ household: true, personal: false, lowWithinDays: 7, hotShare: 0.9 });
  });

  it("merges patches, null puts a key back to its default", () => {
    const base = { sections: { weather: false, home: false }, money: { personal: false } };
    expect(mergeReminderOptions(base, { sections: { weather: null } })).toEqual({ sections: { home: false }, money: { personal: false } });
    expect(mergeReminderOptions(base, { money: { personal: true, hotShare: 0.8 } })).toEqual({ sections: { weather: false, home: false }, money: { personal: true, hotShare: 0.8 } });
    expect(mergeReminderOptions(base, null)).toEqual({});
  });

  it("describes what differs from the defaults", () => {
    expect(describeOptions({})).toBe("");
    expect(describeOptions({ sections: { weather: false }, money: { personal: false, lowWithinDays: 7 } })).toBe("without Weather; money: personal off, dips within 7 days");
  });
});

describe("fullOptionsPatch", () => {
  it("round-trips through merge, clearing what went back to default", () => {
    const stored = { sections: { weather: false, home: false }, money: { personal: false, lowWithinDays: 7 } };
    const edited = { sections: { home: false }, money: { lowWithinDays: 7, hotShare: 0.8 } };
    expect(mergeReminderOptions(stored, fullOptionsPatch(edited))).toEqual(edited);
    expect(mergeReminderOptions(stored, fullOptionsPatch({}))).toEqual({});
  });
});

describe("week plan options", () => {
  it("parses, merges, describes and saves whole", () => {
    const o = parseReminderOptions({ week: { pets: false, sendIfReviewed: true, bogus: false } });
    expect(o).toEqual({ week: { pets: false, sendIfReviewed: true } });
    expect(weekOptions(o)).toMatchObject({ pets: false, sendIfReviewed: true, paydays: true });
    expect(describeOptions(o)).toBe("without pets; sent even once reviewed");
    expect(mergeReminderOptions(o, { week: { sendIfReviewed: null } })).toEqual({ week: { pets: false } });
    expect(mergeReminderOptions({ sections: { weather: false }, ...o }, fullOptionsPatch({ week: { trips: false } }, "WEEK_PLAN"))).toEqual({ week: { trips: false } });
  });
});
