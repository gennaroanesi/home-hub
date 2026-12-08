import { describe, expect, it } from "vitest";
import { cleanAttributes, confirmDetection, faceCandidates, frameScore, frameShowsEnough, personLabels, frameTimes, framesReadyIn, pickFrame, labelsText, cameraKind, cameraLabel, eventSummary, keepFaces, mergeVisitors, monthsFromTo, recordSighting, sameVisit, shouldNotify, visitorExpired } from "./cameras";

describe("cameraKind / cameraLabel", () => {
  it("reads Home Assistant's words", () => {
    expect(cameraKind("ring")).toBe("RING");
    expect(cameraKind("doorbell")).toBe("RING");
    expect(cameraKind("person_detected")).toBe("PERSON");
    expect(cameraKind("package")).toBe("PACKAGE");
    expect(cameraKind("vehicle")).toBe("VEHICLE");
    expect(cameraKind("something")).toBe("MOTION");
  });
  it("names a camera without the stream suffix", () => {
    expect(cameraLabel("camera.front_door_high_resolution_channel")).toBe("Front door");
    expect(cameraLabel("camera.x", "Front Door High Resolution Channel")).toBe("Front Door");
  });
  it("lists months across a year end", () => {
    expect(monthsFromTo("2026-11-20T00:00:00Z", "2027-01-02T00:00:00Z")).toEqual(["2026-11", "2026-12", "2027-01"]);
  });
});

describe("visitors", () => {
  it("become frequent on the 3rd different day within 30 days", () => {
    let v = { id: "v", status: "UNKNOWN" as const, sightingDays: ["2026-11-01"] };
    let r = recordSighting(v, "2026-11-01");
    expect(r).toMatchObject({ status: "UNKNOWN", becameFrequent: false, sightingDays: ["2026-11-01"] });
    r = recordSighting({ ...v, sightingDays: r.sightingDays }, "2026-11-10");
    expect(r.status).toBe("UNKNOWN");
    r = recordSighting({ ...v, sightingDays: r.sightingDays }, "2026-11-20");
    expect(r).toMatchObject({ status: "FREQUENT", becameFrequent: true });
    // Days older than 30 don't count.
    v = { id: "v", status: "UNKNOWN", sightingDays: ["2026-09-01", "2026-09-15"] };
    expect(recordSighting(v, "2026-11-20")).toMatchObject({ status: "UNKNOWN", sightingDays: ["2026-11-20"] });
  });
  it("forgets unknown ones after 30 days without a visit, never named or frequent ones", () => {
    const now = new Date("2026-12-31T00:00:00Z");
    expect(visitorExpired({ id: "a", status: "UNKNOWN", lastSeenAt: "2026-11-20T00:00:00Z" }, now)).toBe(true);
    expect(visitorExpired({ id: "b", status: "UNKNOWN", lastSeenAt: "2026-12-20T00:00:00Z" }, now)).toBe(false);
    expect(visitorExpired({ id: "c", status: "FREQUENT", lastSeenAt: "2026-01-01T00:00:00Z" }, now)).toBe(false);
  });
  it("keeps the newest faces", () => {
    expect(keepFaces(["a", "b", "c", "d", "e", "f", "g", "h"], "i")).toEqual({ keep: ["b", "c", "d", "e", "f", "g", "h", "i"], drop: ["a"] });
  });
  it("merges two visitors: their days together can make them frequent; extra faces go", () => {
    const out = mergeVisitors(
      { id: "a", status: "UNKNOWN", faceIds: ["a1", "a2", "a3", "a4", "a5"], sightingDays: ["2026-12-01", "2026-12-03"], lastSeenAt: "2026-12-03T10:00:00Z", lastEventId: "ea" },
      { id: "b", status: "UNKNOWN", faceIds: ["b1", "b2", "b3", "b4"], sightingDays: ["2026-12-05"], firstSeenAt: "2026-12-05T10:00:00Z", lastSeenAt: "2026-12-05T10:00:00Z", lastEventId: "eb", photoKey: "p.jpg" },
    );
    expect(out.patch).toMatchObject({ id: "a", status: "FREQUENT", name: null, faceIds: ["a1", "a2", "a3", "a4", "a5", "b1", "b2", "b3"], lastEventId: "eb", photoKey: "p.jpg" });
    expect(out.drop).toEqual(["b4"]);
    expect(out.dropPhotoKey).toBeNull();
  });
});

describe("notifications", () => {
  const at = "2026-12-06T15:00:00.000Z";
  const visitor = (status: "UNKNOWN" | "FREQUENT" | "NAMED", notifyOnArrival = false) => ({ type: "visitor" as const, name: status === "NAMED" ? "UPS driver" : null, status, notifyOnArrival });
  it("skip the household, vehicles and named visitors walking up", () => {
    expect(shouldNotify({ kind: "PERSON", occurredAt: at }, { type: "household", name: "Cris" }, [])).toBe(false);
    expect(shouldNotify({ kind: "VEHICLE", occurredAt: at }, { type: "nobody" }, [])).toBe(false);
    expect(shouldNotify({ kind: "PERSON", occurredAt: at, visitorId: "v" }, visitor("NAMED"), [])).toBe(false);
    expect(shouldNotify({ kind: "PERSON", occurredAt: at, visitorId: "v" }, visitor("NAMED", true), [])).toBe(true);
    expect(shouldNotify({ kind: "PERSON", occurredAt: at, visitorId: "v" }, visitor("UNKNOWN"), [])).toBe(true);
    expect(shouldNotify({ kind: "PACKAGE", occurredAt: at, visitorId: "v" }, visitor("NAMED"), [])).toBe(true);
  });
  it("stay quiet for the same visit, but a ring after a person still goes out", () => {
    const recent = [{ kind: "PERSON", occurredAt: "2026-12-06T14:59:00.000Z", notified: true, visitorId: "v" }];
    expect(shouldNotify({ kind: "PERSON", occurredAt: at, visitorId: "v" }, visitor("UNKNOWN"), recent)).toBe(false);
    expect(shouldNotify({ kind: "RING", occurredAt: at, visitorId: "v" }, visitor("UNKNOWN"), recent)).toBe(true);
    expect(sameVisit({ kind: "PERSON", occurredAt: at }, recent)).toBeNull();
    expect(sameVisit({ kind: "PERSON", occurredAt: "2026-12-06T14:59:30.000Z" }, recent)).not.toBeNull();
  });
  it("say who it was", () => {
    expect(eventSummary("PACKAGE", visitor("NAMED"), "Front door")).toBe("📦 Package at Front door · UPS driver");
    expect(eventSummary("RING", { type: "nobody" }, "Front door")).toBe("🔔 Someone rang at Front door");
    expect(eventSummary("PERSON", visitor("UNKNOWN"), "Front door")).toBe("🚶 Someone new at Front door");
  });
});

describe("checking the picture", () => {
  const labels = (...names: [string, number][]) => names.map(([name, confidence]) => ({ name, confidence }));
  it("confirms a person, a vehicle or an animal only when the picture has one", () => {
    expect(confirmDetection("PERSON", labels(["Plant", 95], ["Porch", 90]))).toBe(false);
    expect(confirmDetection("PERSON", labels(["Person", 97]))).toBe(true);
    expect(confirmDetection("PERSON", labels(["Person", 40]))).toBe(false);
    expect(confirmDetection("PERSON", labels(["Plant", 95]), true)).toBe(true); // a face is a person
    expect(confirmDetection("VEHICLE", labels(["Car", 88]))).toBe(true);
  });
  it("never second-guesses rings and packages, or a missing picture", () => {
    expect(confirmDetection("RING", labels(["Plant", 95]))).toBeNull();
    expect(confirmDetection("PACKAGE", labels(["Plant", 95]))).toBeNull();
    expect(confirmDetection("PERSON", null)).toBeNull();
  });
  it("lists what was in the picture", () => {
    expect(labelsText(labels(["Plant", 91.2], ["Person", 98.4], ["Blur", 20]))).toBe("Person 98%, Plant 91%");
  });
  it("keeps Home Assistant's attributes without secrets or links", () => {
    expect(cleanAttributes({ event_id: "abc", event_score: 82, entity_picture: "/api/x?token=1", access_token: "t", friendly_name: "Front Person detected" })).toEqual({
      event_id: "abc",
      event_score: 82,
      friendly_name: "Front Person detected",
    });
    expect(cleanAttributes(null)).toBeNull();
    expect(cleanAttributes({ big: "x".repeat(5000) })).toBeNull();
  });
});

describe("picking the best frame", () => {
  it("samples from 5 seconds before to 5 after, once the recording has them", () => {
    const t = frameTimes("2026-12-07T15:00:10.000Z", 11, 5_000, 5_000);
    expect(t[0]).toBe("2026-12-07T15:00:05.000Z");
    expect(t[5]).toBe("2026-12-07T15:00:10.000Z");
    expect(t[10]).toBe("2026-12-07T15:00:15.000Z");
    expect(framesReadyIn("2026-12-07T15:00:10.000Z", Date.parse("2026-12-07T15:00:12.000Z"))).toBe(4_000);
    expect(framesReadyIn("2026-12-07T15:00:10.000Z", Date.parse("2026-12-07T15:01:00.000Z"))).toBe(0);
  });
  it("scores a frame on what Unifi saw, bigger beats farther away", () => {
    expect(frameScore("PERSON", [{ name: "Plant", confidence: 99 }])).toBe(0);
    expect(frameScore("PERSON", [{ name: "Person", confidence: 50, area: 0.5 }])).toBe(0);
    const far = frameScore("PERSON", [{ name: "Person", confidence: 95, area: 0.02 }]);
    const near = frameScore("PERSON", [{ name: "Person", confidence: 90, area: 0.3 }]);
    expect(near).toBeGreaterThan(far);
    expect(frameScore("PACKAGE", [{ name: "Cardboard", confidence: 80 }])).toBeCloseTo(0.8);
    expect(frameScore("RING", [{ name: "Person", confidence: 80 }])).toBeCloseTo(0.8);
  });
  it("keeps an enrolled face first, then the biggest face, then the best score, then the closest", () => {
    const base = { score: 0, offsetMs: 0 };
    expect(pickFrame([{ ...base, offsetMs: 3000 }, { ...base, offsetMs: -1000 }, { ...base, offsetMs: 2000 }])).toBe(1);
    expect(pickFrame([{ ...base, score: 1.2 }, { ...base, score: 1.5, offsetMs: -4000 }])).toBe(1);
    expect(
      pickFrame([
        { ...base, score: 2, face: { faceFound: false, enrolledSimilarity: null, faceArea: 0 } },
        { ...base, score: 1, face: { faceFound: true, enrolledSimilarity: null, faceArea: 0.01 } },
        { ...base, score: 1, face: { faceFound: true, enrolledSimilarity: null, faceArea: 0.03 } },
      ]),
    ).toBe(2);
    expect(
      pickFrame([
        { ...base, score: 1, face: { faceFound: true, enrolledSimilarity: null, faceArea: 0.2 } },
        { ...base, score: 1, face: { faceFound: true, enrolledSimilarity: 93, faceArea: 0.01 } },
      ]),
    ).toBe(1);
    expect(pickFrame([])).toBe(-1);
  });
  it("stops at a frame with a face for people, with what Unifi saw for the rest", () => {
    expect(frameShowsEnough("PERSON", { score: 1.5, faceFound: false })).toBe(false);
    expect(frameShowsEnough("RING", { score: 0, faceFound: true })).toBe(true);
    expect(frameShowsEnough("PACKAGE", { score: 0.8, faceFound: false })).toBe(true);
    expect(frameShowsEnough("VEHICLE", { score: 0, faceFound: false })).toBe(false);
    expect(frameShowsEnough("MOTION", { score: 0, faceFound: false })).toBe(true);
  });
  it("counts a person close by, not a passer-by far away", () => {
    const labels = personLabels([{ confidence: 99, area: 0.002, face: false }, { confidence: 98, area: 0.04, face: false }]);
    expect(labels.map((l) => l.name)).toEqual(["Person far away", "Person"]);
    expect(confirmDetection("PERSON", personLabels([{ confidence: 99, area: 0.002, face: false }]))).toBe(false);
    expect(confirmDetection("PERSON", personLabels([{ confidence: 99, area: 0.003, face: true }]))).toBe(true);
  });
  it("searches faces on the best few frames, else the ones closest to the event", () => {
    const f = (score: number, offsetMs: number) => ({ score, offsetMs });
    expect(faceCandidates([f(0, -5000), f(1.1, -2000), f(1.4, 0), f(0.9, 2000), f(1.2, 4000)])).toEqual([2, 4, 1]);
    expect(faceCandidates([f(0, -5000), f(0, -1000), f(0, 500), f(0, 5000)], 2)).toEqual([2, 1]);
  });
});
