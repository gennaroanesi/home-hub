import { describe, expect, it } from "vitest";
import { batteryUsage, type LocationLogRow } from "./location";

const row = (at: string, mode: string, level: number | null, state = "unplugged", fixes = 0): LocationLogRow => ({ at, mode, batteryLevel: level, batteryState: state, lowPowerMode: false, fixes });

describe("batteryUsage", () => {
  it("charges each stretch to the earlier report's mode, skipping charging and long gaps", () => {
    const rows = [
      row("2026-12-11T10:00:00Z", "place", 0.9),
      row("2026-12-11T12:00:00Z", "place", 0.86, "unplugged", 10),
      row("2026-12-11T12:30:00Z", "moving", 0.85, "unplugged", 5), // place stretch: 0.5h, 1%
      row("2026-12-11T13:30:00Z", "moving", 0.79, "unplugged", 600), // moving: 1h, 6%
      row("2026-12-11T14:00:00Z", "moving", 0.95, "charging", 100), // charging: fixes only
      row("2026-12-12T03:00:00Z", "place", 0.9), // 13h gap: skipped
    ];
    const u = Object.fromEntries(batteryUsage(rows).map((m) => [m.mode, m]));
    expect(u.place).toMatchObject({ hours: 2.5, batteryPercent: 5, percentPerHour: 2, fixes: 15 });
    expect(u.moving).toMatchObject({ hours: 1, batteryPercent: 6, percentPerHour: 6, fixes: 700 });
  });

  it("leaves rates out when battery levels are unknown", () => {
    const u = batteryUsage([row("2026-12-11T10:00:00Z", "moving", null, "unknown"), row("2026-12-11T11:00:00Z", "moving", null, "unknown", 120)]);
    expect(u).toEqual([{ mode: "moving", hours: 0, batteryPercent: 0, percentPerHour: null, fixes: 120, fixesPerHour: 120 }]);
  });
});
