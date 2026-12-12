import { describe, expect, it } from "vitest";
import { cameraSignal, explainHaError, haVerdict, type CameraEventLite, type HaStatus } from "./ha-health";

const now = new Date("2026-12-11T23:30:00Z");
const ok: HaStatus = { configured: true, api: { ok: true, ms: 420, version: "2026.12.1" }, protect: { ok: true, state: "loaded" } };
const failed = (at: string): CameraEventLite => ({ occurredAt: at, snapshotKey: null, problem: "Recording: fetch failed (used the live picture) · Snapshot: fetch failed" });
const pic = (at: string): CameraEventLite => ({ occurredAt: at, snapshotKey: `home/cameras/${at}.jpg` });

describe("haVerdict", () => {
  it("is down when Home Hub can't reach HA, naming the Nabu Casa cause and the events without pictures", () => {
    const v = haVerdict(
      { configured: true, api: { ok: false, error: "fetch failed: Client network socket disconnected before secure TLS connection was established (ECONNRESET)" } },
      [failed("2026-12-11T23:04:00Z"), failed("2026-12-11T20:12:00Z"), pic("2026-12-11T00:28:00Z")],
      now,
    );
    expect(v.level).toBe("down");
    expect(v.detail).toMatch(/Nabu Casa/);
    expect(v.detail).toMatch(/2 camera events/);
  });

  it("warns when it's back but pictures failed since the last good one", () => {
    const v = haVerdict(ok, [failed("2026-12-11T23:04:00Z"), pic("2026-12-11T00:28:00Z")], now);
    expect(v).toMatchObject({ level: "warn", title: expect.stringMatching(/recent camera pictures failed/) });
  });

  it("warns when Protect isn't loaded, or HA went quiet", () => {
    expect(haVerdict({ ...ok, protect: { ok: false, state: "setup_error" } }, [pic("2026-12-11T20:00:00Z")], now).level).toBe("warn");
    expect(haVerdict(ok, [pic("2026-12-05T20:00:00Z")], now).title).toMatch(/no camera events lately/);
  });

  it("is ok when HA answers and pictures arrive", () => {
    expect(haVerdict(ok, [pic("2026-12-11T23:04:00Z"), failed("2026-12-11T20:12:00Z")], now)).toMatchObject({ level: "ok", detail: expect.stringMatching(/2026\.12\.1.*0\.4 s/) });
  });
});

describe("cameraSignal / explainHaError", () => {
  it("counts only unreachable failures after the last picture", () => {
    const s = cameraSignal([failed("2026-12-11T23:00:00Z"), { occurredAt: "2026-12-11T22:00:00Z", problem: "Nothing in the picture" }, pic("2026-12-11T21:00:00Z"), failed("2026-12-11T20:00:00Z")]);
    expect(s).toEqual({ lastEventAt: "2026-12-11T23:00:00Z", lastPictureAt: "2026-12-11T21:00:00Z", failedSince: 1 });
  });

  it("says why in plain words", () => {
    expect(explainHaError("HTTP 401")).toMatch(/token/);
    expect(explainHaError("The operation was aborted due to timeout")).toMatch(/in time/);
  });
});
