import { describe, expect, it } from "vitest";
import { currentHealth, failedMessageLabel, householdGroupChoice, outboundByStatus, parseBotGroups, sinceLabel, whatsappVerdict, withTimeout } from "./whatsapp-health";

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

describe("the WhatsApp card's helpers", () => {
  it("reads the bot's groups however deep the JSON string is", () => {
    const groups = [{ id: "g1@g.us", subject: "Home" }];
    expect(parseBotGroups(JSON.stringify(JSON.stringify(groups)))).toEqual(groups);
    expect(parseBotGroups("not json")).toEqual([]);
    expect(parseBotGroups(null)).toEqual([]);
  });
  it("offers the saved group when the bot listed none", () => {
    expect(householdGroupChoice([], "g9", null)).toEqual({ options: [{ id: "g9", subject: "g9" }], selected: "g9" });
    expect(householdGroupChoice([{ id: "g1", subject: "Home" }], null, "g1").selected).toBe("g1");
    expect(householdGroupChoice([], null, null).options).toEqual([]);
  });
  it("says how long ago", () => {
    expect(sinceLabel(null, now)).toBe("—");
    expect(sinceLabel("2026-12-02T17:55:00Z", now)).toBe("5 min ago");
    expect(sinceLabel("2026-12-02T15:00:00Z", now)).toBe("3 h ago");
    expect(failedMessageLabel({ id: "m", text: "", createdAt: "2026-12-02T17:59:50Z", target: "PERSON", kind: "REMINDER" }, now)).toBe("just now · REMINDER to a person");
  });
});

describe("withTimeout", () => {
  it("passes a quick answer through", async () => {
    const late: string[] = [];
    expect(await withTimeout(Promise.resolve(3), 50, 0, "x", late)).toBe(3);
    expect(late).toEqual([]);
  });
  it("falls back and names the lookup when it stalls", async () => {
    const late: string[] = [];
    expect(await withTimeout(new Promise<number>(() => {}), 10, 0, "the send queue", late)).toBe(0);
    expect(late).toEqual(["the send queue"]);
  });
  it("falls back on a rejection without calling it late", async () => {
    const late: string[] = [];
    expect(await withTimeout(Promise.reject(new Error("no")), 50, 7, "x", late)).toBe(7);
    expect(late).toEqual([]);
  });
});

describe("outboundByStatus", () => {
  it("stops after maxPages", async () => {
    let calls = 0;
    const client = { graphql: async () => (calls++, { data: { listHomeOutboundMessageByStatus: { items: [{ id: String(calls), createdAt: `2026-01-0${calls}` }], nextToken: "more" } } }) };
    const rows = await outboundByStatus(client, "FAILED", 2);
    expect(calls).toBe(2);
    expect(rows.map((r) => r.id)).toEqual(["1", "2"]);
  });
});
