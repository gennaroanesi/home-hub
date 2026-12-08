import { describe, expect, it } from "vitest";
import { EMPTY_STATE, applyReport, clockText, distanceMeters, placeAt, placesToWatch, pointNear, trailKm, trailToKeep, whereText } from "./location";

const home = { id: "home", name: "Home", latitude: 30.2672, longitude: -97.7431, radiusMeters: 150 };
// ~2.2 km north of home.
const work = { id: "work", name: "Work", latitude: 30.2872, longitude: -97.7431, radiusMeters: 200 };
const places = [home, work];
const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 15, min)).toISOString();

describe("geometry", () => {
  it("measures distance", () => {
    expect(Math.round(distanceMeters(home, work) / 100)).toBe(22);
  });
  it("finds the place a position is in, with a little slack for accuracy", () => {
    expect(placeAt(places, { latitude: 30.2673, longitude: -97.7431, accuracy: 10, at: at(0) })?.id).toBe("home");
    expect(placeAt(places, { latitude: 30.28, longitude: -97.7431, accuracy: 10, at: at(0) })).toBeNull();
    // A useless fix (2 km accuracy) never places anyone.
    expect(placeAt(places, { latitude: 30.2672, longitude: -97.7431, accuracy: 2000, at: at(0) })).toBeNull();
  });
  it("watches the closest places when there are too many", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, latitude: 30 + i * 0.01, longitude: -97 }));
    const picked = placesToWatch(many, { latitude: 30.24, longitude: -97 });
    expect(picked).toHaveLength(20);
    expect(picked[0].id).toBe("p24");
  });
});

describe("applyReport", () => {
  it("records an arrival and a departure from geofence crossings", () => {
    const a = applyReport(EMPTY_STATE, { crossings: [{ placeId: "work", kind: "ENTER", at: at(0) }] }, places);
    expect(a.state.placeId).toBe("work");
    expect(a.visits).toEqual([{ placeId: "work", placeName: "Work", kind: "ENTER", at: at(0) }]);
    const b = applyReport(a.state, { crossings: [{ placeId: "work", kind: "EXIT", at: at(30) }] }, places);
    expect(b.state).toMatchObject({ placeId: null, lastPlaceName: "Work", leftAt: at(30) });
    expect(b.visits.map((v) => v.kind)).toEqual(["EXIT"]);
  });

  it("ignores repeats and stale crossings, so a report can be resent", () => {
    const a = applyReport(EMPTY_STATE, { crossings: [{ placeId: "work", kind: "ENTER", at: at(10) }] }, places);
    const again = applyReport(a.state, { crossings: [{ placeId: "work", kind: "ENTER", at: at(10) }] }, places);
    expect(again.visits).toEqual([]);
    const stale = applyReport(a.state, { crossings: [{ placeId: "home", kind: "ENTER", at: at(5) }] }, places);
    expect(stale.visits).toEqual([]);
  });

  it("arriving somewhere else leaves the old place first; its late exit is ignored", () => {
    const a = applyReport(EMPTY_STATE, { crossings: [{ placeId: "work", kind: "ENTER", at: at(0) }] }, places);
    const b = applyReport(a.state, { crossings: [{ placeId: "home", kind: "ENTER", at: at(20) }, { placeId: "work", kind: "EXIT", at: at(21) }] }, places);
    expect(b.visits.map((v) => `${v.kind} ${v.placeId}`)).toEqual(["EXIT work", "ENTER home"]);
    expect(b.state.placeId).toBe("home");
  });

  it("infers crossings from the position", () => {
    const inside = applyReport(EMPTY_STATE, { position: { latitude: 30.2673, longitude: -97.7432, accuracy: 20, at: at(0) } }, places);
    expect(inside.state.placeId).toBe("home");
    // Near the edge with a fuzzy fix: still home.
    const edge = applyReport(inside.state, { position: { latitude: 30.2672 + 0.0018, longitude: -97.7431, accuracy: 80, at: at(5) } }, places);
    expect(edge.state.placeId).toBe("home");
    const away = applyReport(inside.state, { position: { latitude: 30.277, longitude: -97.7431, accuracy: 20, at: at(10) } }, places);
    expect(away.state).toMatchObject({ placeId: null, lastPlaceId: "home", leftAt: at(10) });
  });

  it("leaves a place that was deleted", () => {
    const s = { ...EMPTY_STATE, placeId: "gone", placeName: "Old gym", arrivedAt: at(0) };
    const r = applyReport(s, { position: { latitude: 30.277, longitude: -97.7431, accuracy: 20, at: at(10) } }, places);
    expect(r.state).toMatchObject({ placeId: null, lastPlaceName: "Old gym" });
  });
});

describe("whereText", () => {
  const now = new Date(at(42));
  it("says where someone is", () => {
    expect(whereText({ ...EMPTY_STATE, placeId: "work", placeName: "Work", arrivedAt: at(2) }, now, "America/Chicago")).toBe("At Work since 9:02 AM");
    expect(whereText({ ...EMPTY_STATE, lastPlaceName: "Work", leftAt: at(30), positionAt: at(40) }, now, "America/Chicago")).toBe(
      "Left Work at 9:30 AM (12 min ago) · last update 2 min ago",
    );
    expect(whereText({ ...EMPTY_STATE, sharing: "PAUSED" }, now, "America/Chicago")).toBe("Not sharing location");
  });
  it("names the day when it isn't today", () => {
    expect(clockText(new Date(Date.parse(at(0)) - 86400000).toISOString(), now, "America/Chicago")).toBe("yesterday 9:00 AM");
  });
});

describe("trail", () => {
  it("keeps precise, new, non-repeated points in order", () => {
    const pts = [
      { latitude: 30.28, longitude: -97.74, accuracy: 10, at: at(10) },
      { latitude: 30.27, longitude: -97.74, accuracy: 10, at: at(0) },
      { latitude: 30.27001, longitude: -97.74, accuracy: 10, at: at(0) },
      { latitude: 30.29, longitude: -97.74, accuracy: 900, at: at(20) },
      { latitude: 30.26, longitude: -97.74, accuracy: 10, at: at(30) },
    ];
    expect(trailToKeep(pts, null).map((p) => p.at)).toEqual([at(0), at(10), at(30)]);
    expect(trailToKeep(pts, at(10)).map((p) => p.at)).toEqual([at(30)]);
  });
  it("measures distance and finds the point nearest a time", () => {
    expect(trailKm([home, work])).toBeCloseTo(2.2, 1);
    const pts = [{ at: at(0) }, { at: at(40) }];
    expect(pointNear(pts, at(25))?.at).toBe(at(40));
    expect(pointNear(pts, new Date(Date.parse(at(40)) + 3600000).toISOString())).toBeNull();
  });
});
