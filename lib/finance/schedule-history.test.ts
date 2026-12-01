import { describe, expect, it } from "vitest";
import { scheduleHistory } from "./schedule-history";

const tx = (id: string, date: string, amount: number, status = "POSTED") => ({ id, date, amount, status, accountId: "a" });

describe("scheduleHistory", () => {
  it("lists posted payments newest first with the difference and the gap", () => {
    const h = scheduleHistory([tx("b", "2026-10-01", -2500), tx("a", "2026-09-01", -2500), tx("c", "2026-10-31", -2512.4), tx("p", "2026-12-01", -2500, "PENDING")], -2500);
    expect(h.rows.map((r) => r.id)).toEqual(["c", "b", "a"]);
    expect(h.rows.map((r) => r.diff)).toEqual([-12.4, 0, 0]);
    expect(h.rows.map((r) => r.gapDays)).toEqual([30, 30, null]);
    expect(h.pending.map((t) => t.id)).toEqual(["p"]);
    expect(h).toMatchObject({ count: 3, total: -7512.4, average: -2504.13, first: "2026-09-01", last: "2026-10-31", typicalGapDays: 30 });
  });

  it("handles a schedule with nothing linked", () => {
    expect(scheduleHistory([], -10)).toMatchObject({ rows: [], count: 0, total: 0, average: null, first: null, last: null, typicalGapDays: null });
  });

  it("uses the middle gap, so one late payment doesn't skew it", () => {
    const h = scheduleHistory([tx("a", "2026-01-01", 100), tx("b", "2026-01-15", 100), tx("c", "2026-01-29", 100), tx("d", "2026-03-01", 100)], 100);
    expect(h.typicalGapDays).toBe(14);
  });
});
