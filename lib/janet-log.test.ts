import { describe, expect, it } from "vitest";
import { messageText, messageVerdict, messageVisibleTo } from "./janet-log";

const NOW = Date.parse("2026-12-12T17:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

describe("messageVerdict", () => {
  it("names each step", () => {
    expect(messageVerdict({ id: "a", status: "IGNORED", ignoredReason: "Not addressed to Janet" }, null, NOW)).toMatchObject({ state: "IGNORED", why: "Not addressed to Janet", retryable: true });
    expect(messageVerdict({ id: "a", status: "IGNORED", ignoredReason: "The file couldn't be read" }, null, NOW).retryable).toBe(false);
    expect(messageVerdict({ id: "a", status: "PENDING", createdAt: ago(1) }, null, NOW).state).toBe("QUEUED");
    expect(messageVerdict({ id: "a", status: "PENDING", createdAt: ago(10) }, null, NOW)).toMatchObject({ state: "NOT_PICKED_UP", retryable: true });
    expect(messageVerdict({ id: "a", status: "PROCESSING", createdAt: ago(3), processingStartedAt: ago(3) }, null, NOW).state).toBe("WORKING");
    expect(messageVerdict({ id: "a", status: "PROCESSING", createdAt: ago(30), processingStartedAt: ago(30) }, null, NOW)).toMatchObject({ state: "STOPPED", retryable: true });
    expect(messageVerdict({ id: "a", status: "FAILED", error: "Overloaded" }, null, NOW)).toMatchObject({ state: "FAILED", why: "Overloaded", retryable: true });
  });
  it("follows the reply to WhatsApp", () => {
    const row = { id: "a", status: "RESPONDED", createdAt: ago(10), processingStartedAt: "2026-12-12T16:50:02Z", respondedAt: "2026-12-12T16:50:20Z" };
    const v = messageVerdict(row, { status: "SENT", sentAt: "2026-12-12T16:50:21Z" }, NOW);
    expect(v).toMatchObject({ state: "DELIVERED", why: null, turnSeconds: 18, sendSeconds: 1 });
    expect(messageVerdict({ ...row, respondedAt: ago(1) }, { status: "PENDING" }, NOW).state).toBe("ANSWERED");
    expect(messageVerdict(row, { status: "PENDING" }, NOW).state).toBe("NOT_DELIVERED");
    expect(messageVerdict(row, { status: "FAILED", error: "no phone" }, NOW).why).toContain("no phone");
    expect(messageVerdict(row, null, NOW).state).toBe("NOT_DELIVERED");
  });
});

describe("messageVisibleTo", () => {
  it("keeps direct messages to their sender", () => {
    expect(messageVisibleTo({ channel: "WA_GROUP" }, null)).toBe(true);
    expect(messageVisibleTo({ channel: "WA_DM", senderPersonId: "p1" }, "p1")).toBe(true);
    expect(messageVisibleTo({ channel: "WA_DM", senderPersonId: "p1" }, "p2")).toBe(false);
    expect(messageVisibleTo({ channel: "WA_DM", senderPersonId: "p1" }, "p1", true)).toBe(false);
  });
});

describe("messageText", () => {
  it("drops the sender prefix", () => {
    expect(messageText("Gennaro: hi", "Gennaro")).toBe("hi");
    expect(messageText("hi", "Gennaro")).toBe("hi");
  });
});
