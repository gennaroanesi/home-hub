import { describe, expect, it } from "vitest";

import { asTier, tierOf, tiersFromRows } from "./device-tiers-server";

describe("device tiers", () => {
  it("a device missing from the store is read-only", () => {
    expect(tierOf({ "lock.front": "HIGH" }, "lock.front")).toBe("HIGH");
    expect(tierOf({ "lock.front": "HIGH" }, "light.kitchen")).toBe("READ_ONLY");
  });

  it("seeds from the rows' mirror, keeping only real controllable tiers", () => {
    expect(
      tiersFromRows([
        { entityId: "lock.front", sensitivity: "HIGH" },
        { entityId: "light.kitchen", sensitivity: "LOW" },
        { entityId: "sensor.temp", sensitivity: "READ_ONLY" },
        { entityId: "switch.x", sensitivity: null },
        { entityId: "switch.y", sensitivity: "ROOT" },
      ]),
    ).toEqual({ "lock.front": "HIGH", "light.kitchen": "LOW" });
  });

  it("only knows the four tiers", () => {
    expect(asTier("MEDIUM")).toBe("MEDIUM");
    expect(asTier("high")).toBeNull();
  });
});
