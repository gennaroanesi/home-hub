import { describe, expect, it } from "vitest";
import { PERSON_PRESET_FEATURES, hasFeature, isCareStatus, personFeatures, presetOf } from "./person-features";

describe("person features", () => {
  it("defaults from the login until set up", () => {
    expect(personFeatures({ cognitoUsername: "g" })).toEqual(["WORK", "FINANCE", "WARDROBE", "CHORES", "BOTH"]);
    expect(personFeatures({})).toEqual(["CARE", "WARDROBE", "CHORES"]);
    expect(personFeatures({ showInFinance: true })).toEqual(["CARE", "FINANCE", "WARDROBE", "CHORES"]);
  });

  it("uses the saved list exactly once set, even when empty", () => {
    expect(personFeatures({ cognitoUsername: "g", features: ["WARDROBE", "BOTH", "bogus", null] })).toEqual(["WARDROBE", "BOTH"]);
    expect(personFeatures({ cognitoUsername: "g", features: [] })).toEqual([]);
    expect(hasFeature({ features: ["CARE"] }, "WORK")).toBe(false);
    expect(hasFeature(null, "WORK")).toBe(false);
  });

  it("recognizes presets and care statuses", () => {
    expect(presetOf([...PERSON_PRESET_FEATURES.BABY.features])).toBe("BABY");
    expect(presetOf(["CHORES", "WARDROBE"])).toBe("TEEN");
    expect(presetOf(["CARE", "FINANCE"])).toBeNull();
    expect(isCareStatus("NANNY")).toBe(true);
    expect(isCareStatus("WORKING_HOME")).toBe(false);
  });
});
