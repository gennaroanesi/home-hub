import { describe, expect, it } from "vitest";
import { DAY_STATUS_COLORS, HOUSEHOLD_SWATCH, TRIP_TYPE_COLORS, personEventStyle, solid, tint } from "./calendar-colors";

describe("calendar colors", () => {
  it("tints a person's color toward white, and normalizes it", () => {
    expect(tint("#000000", 0.5)).toBe("#808080");
    expect(tint("#f00", 1)).toBe("#ffffff");
    expect(tint("not a color")).toBe(HOUSEHOLD_SWATCH.fill);
    expect(solid("#3A5")).toBe("#33aa55");
    expect(solid(null)).toBe("#6B7280");
  });

  it("styles an event by its people: one tint, a gradient for several, grey for nobody", () => {
    const one = personEventStyle(["#7c3aed"]);
    expect(one.background).toBe(tint("#7c3aed"));
    expect(one.borderLeft).toBe("3px solid #7c3aed");
    expect(personEventStyle(["#7c3aed", "#2563eb"]).background).toBe(`linear-gradient(90deg, ${tint("#7c3aed")}, ${tint("#2563eb")})`);
    expect(personEventStyle([]).background).toBe(HOUSEHOLD_SWATCH.fill);
  });

  it("gives every status and trip type its own fill", () => {
    const fills = [...Object.values(DAY_STATUS_COLORS), ...Object.values(TRIP_TYPE_COLORS)].map((s) => s.fill.toLowerCase());
    expect(new Set(fills).size).toBe(fills.length);
  });
});
