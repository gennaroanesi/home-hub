import { describe, expect, it } from "vitest";
import { currentHealth, whatsappVerdict } from "./whatsapp-health";

const now = new Date("2026-12-02T18:00:00Z");
const running = { configured: true, task: { lastStatus: "RUNNING", startedAt: null }, service: { desired: 1, running: 1, pending: 0, rolling: false } };
const empty = { pending: 0, oldestPendingAt: null };

describe("whatsappVerdict", () => {
  it("trusts the bot's own report only while its heartbeat is fresh; asks for the group", () => {
    const report = { status: "open", heartbeatAt: "2026-12-02T17:59:00Z", groupJid: null };
    expect(currentHealth(report, null, now)).toBe(report);
    expect(currentHealth({ ...report, heartbeatAt: "2026-12-02T17:50:00Z" }, { status: "disconnected" }, now)?.status).toBe("disconnected");
    expect(whatsappVerdict({ ...running, health: report }, empty, now).title).toMatch(/no household group/);
  });

  it("connected, with or without stuck messages", () => {
    expect(whatsappVerdict({ ...running, health: { status: "open" } }, empty, now)).toMatchObject({ level: "ok", showQr: false });
    expect(whatsappVerdict({ ...running, health: { status: "open" } }, { pending: 3, oldestPendingAt: "2026-12-02T17:40:00Z" }, now)).toMatchObject({ level: "warn", title: "Connected, but messages are stuck" });
  });

  it("asks to scan when the bot waits for a QR or was logged out", () => {
    expect(whatsappVerdict({ ...running, health: { status: "disconnected", waitingForScan: true } }, empty, now)).toMatchObject({ level: "down", showQr: true });
    expect(whatsappVerdict({ ...running, health: { status: "disconnected", loggedOut: true } }, empty, now).showQr).toBe(true);
  });

  it("off, missing, starting or silent", () => {
    expect(whatsappVerdict({ configured: false }, empty, now).title).toBe("Not set up");
    expect(whatsappVerdict({ ...running, service: { ...running.service, desired: 0 }, task: null }, empty, now).title).toMatch(/switched off/);
    expect(whatsappVerdict({ ...running, task: null }, empty, now).title).toMatch(/isn't running/);
    expect(whatsappVerdict({ ...running, task: { lastStatus: "PROVISIONING", startedAt: null } }, empty, now).level).toBe("warn");
    expect(whatsappVerdict({ ...running, health: null }, empty, now).title).toMatch(/isn't reporting/);
  });
});
