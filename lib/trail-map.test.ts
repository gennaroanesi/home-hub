import { describe, expect, it } from "vitest";
import { trailSegments } from "./trail-map";

const pt = (min: number, lat: number) => ({ latitude: lat, longitude: -97.6, at: new Date(Date.UTC(2026, 11, 9, 13, 0) + min * 60000).toISOString() });

describe("trailSegments", () => {
  it("draws recorded stretches solid and dashes a long jump with nothing between", () => {
    // A drive every half minute, then 5 minutes and ~5.5 km with no positions.
    const pts = [pt(0, 30.5), pt(0.5, 30.502), pt(1, 30.504), pt(6, 30.554), pt(6.5, 30.556)];
    const { runs, gaps } = trailSegments(pts);
    expect(runs).toHaveLength(2);
    expect(runs[0]).toHaveLength(3);
    expect(gaps).toEqual([[[30.504, -97.6], [30.554, -97.6]]]);
  });

  it("keeps a long stop in one place as part of the route, and drops repeats", () => {
    const pts = [pt(0, 30.5), pt(0, 30.5), pt(20, 30.5001), pt(21, 30.502)];
    const { runs, gaps } = trailSegments(pts);
    expect(gaps).toEqual([]);
    expect(runs).toEqual([[[30.5, -97.6], [30.5001, -97.6], [30.502, -97.6]]]);
  });
});
