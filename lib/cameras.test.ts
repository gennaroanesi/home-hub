import { describe, expect, it } from "vitest";
import { cameraKind, cameraLabel, eventSummary, keepFaces, monthsFromTo, recordSighting, sameVisit, shouldNotify, visitorExpired } from "./cameras";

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
