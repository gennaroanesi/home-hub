import { describe, expect, it } from "vitest";
import { cleanAttributes, confirmDetection, labelsText, cameraKind, cameraLabel, eventSummary, keepFaces, monthsFromTo, recordSighting, sameVisit, shouldNotify, visitorExpired } from "./cameras";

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
    expect(keepFaces(["a", "b", "c", "d", "e"], "f")).toEqual({ keep: ["b", "c", "d", "e", "f"], drop: ["a"] });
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
