import { describe, expect, it } from "vitest";
import { buildFloorSvg, rectPoints, roomOutline, roomSummary } from "./floorplan";

describe("room panel helpers", () => {
  it("drops broken points", () => {
    expect(roomOutline([{ x: 0, y: 0 }, null, { x: Number.NaN, y: 1 }, undefined, { x: 2, y: 3 }])).toEqual([
      { x: 0, y: 0 },
      { x: 2, y: 3 },
    ]);
    expect(roomOutline(null)).toEqual([]);
  });
  it("summarizes kind and size", () => {
    expect(roomSummary(null, [])).toBe("Room");
    expect(roomSummary("BEDROOM", rectPoints(0, 0, 12, 14))).toContain("168 sq ft");
    expect(roomSummary("YARD", rectPoints(0, 0, 30, 30))).toContain("≈ 100 sq yd");
  });
  it("can leave out the dark styles", () => {
    const rooms = [{ id: "r1", name: "Den", kind: "OTHER", points: rectPoints(0, 0, 10, 10) }];
    expect(buildFloorSvg(rooms)).toContain("prefers-color-scheme: dark");
    expect(buildFloorSvg(rooms, { lightOnly: true })).not.toContain("prefers-color-scheme: dark");
  });
});
