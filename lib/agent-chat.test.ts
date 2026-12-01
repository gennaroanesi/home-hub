import { describe, expect, it } from "vitest";
import { awaitingReply, firstReplyAfter, parseJsonField, waitForAgentReply } from "./agent-chat";

const row = (id: string, role: string, createdAt: string) => ({ id, role, content: id, createdAt });

describe("agent chat replies", () => {
  it("picks the first assistant row after the message", () => {
    const rows = [row("old", "assistant", "2026-12-01T10:00:00Z"), row("b", "assistant", "2026-12-01T10:02:00Z"), row("a", "assistant", "2026-12-01T10:01:00Z"), row("u", "user", "2026-12-01T10:03:00Z")];
    expect(firstReplyAfter(rows, "2026-12-01T10:00:30Z")?.id).toBe("a");
    expect(firstReplyAfter(rows, "2026-12-01T10:02:00Z")).toBeNull();
  });

  it("knows a turn is still waiting only when the last row is a recent user message", () => {
    const now = Date.parse("2026-12-01T10:05:00Z");
    expect(awaitingReply([row("a", "assistant", "2026-12-01T10:00:00Z"), row("u", "user", "2026-12-01T10:04:00Z")], now)?.id).toBe("u");
    expect(awaitingReply([row("u", "user", "2026-12-01T09:00:00Z")], now)).toBeNull();
    expect(awaitingReply([row("u", "user", "2026-12-01T10:04:00Z"), row("a", "assistant", "2026-12-01T10:04:30Z")], now)).toBeNull();
    expect(awaitingReply([], now)).toBeNull();
  });

  it("parses JSON fields either way", () => {
    expect(parseJsonField<number[]>("[1,2]")).toEqual([1, 2]);
    expect(parseJsonField<number[]>([1])).toEqual([1]);
    expect(parseJsonField("{bad")).toBeUndefined();
    expect(parseJsonField(null)).toBeUndefined();
  });

  it("polls until the reply lands", async () => {
    let calls = 0;
    const model = {
      list: async () => {
        calls++;
        return { data: calls < 3 ? [] : [row("r", "assistant", "2026-12-01T10:00:05Z")], nextToken: null };
      },
    };
    const reply = await waitForAgentReply(model, "c", "2026-12-01T10:00:00Z", { intervalMs: 1, timeoutMs: 1000 });
    expect(reply?.id).toBe("r");
    expect(calls).toBe(3);
  });

  it("gives up when cancelled", async () => {
    const model = { list: async () => ({ data: [], nextToken: null }) };
    let n = 0;
    expect(await waitForAgentReply(model, "c", "x", { intervalMs: 1, cancelled: () => ++n > 2 })).toBeNull();
  });
});
