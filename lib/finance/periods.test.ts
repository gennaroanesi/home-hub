import { describe, expect, it } from "vitest";
import { defaultCadences, periodContaining, periodFromParam, periodRange, periodToParam, shiftPeriod, switchKind, type Period } from "./periods";

const today = "2026-11-09";

describe("periods", () => {
  it("gives calendar ranges and labels", () => {
    expect(periodRange({ kind: "month", year: 2027, month: 2 }, today)).toEqual({ fromIso: "2027-02-01", toIso: "2027-02-28", label: "February 2027" });
    expect(periodRange({ kind: "quarter", year: 2026, quarter: 4 }, today)).toMatchObject({ fromIso: "2026-10-01", toIso: "2026-12-31", label: "Q4 2026" });
    expect(periodRange({ kind: "year", year: 2026 }, today)).toMatchObject({ fromIso: "2026-01-01", toIso: "2026-12-31" });
    expect(periodRange({ kind: "last3" }, today)).toMatchObject({ fromIso: "2026-08-10", toIso: "2026-11-09" });
  });

  it("steps across year boundaries", () => {
    expect(shiftPeriod({ kind: "month", year: 2026, month: 12 }, 1)).toEqual({ kind: "month", year: 2027, month: 1 });
    expect(shiftPeriod({ kind: "quarter", year: 2026, quarter: 1 }, -1)).toEqual({ kind: "quarter", year: 2025, quarter: 4 });
    expect(shiftPeriod({ kind: "last3" }, 1)).toEqual({ kind: "last3" });
  });

  it("switches kind around today, or the start of a past period", () => {
    expect(switchKind({ kind: "month", year: 2026, month: 11 }, "quarter", today)).toEqual({ kind: "quarter", year: 2026, quarter: 4 });
    expect(switchKind({ kind: "month", year: 2026, month: 5 }, "quarter", today)).toEqual({ kind: "quarter", year: 2026, quarter: 2 });
    expect(periodContaining("year", today)).toEqual({ kind: "year", year: 2026 });
  });

  it("round-trips through the URL form and rejects junk", () => {
    const all: Period[] = [{ kind: "month", year: 2026, month: 3 }, { kind: "quarter", year: 2026, quarter: 2 }, { kind: "year", year: 2025 }, { kind: "last3" }];
    for (const p of all) expect(periodFromParam(periodToParam(p))).toEqual(p);
    expect(periodFromParam("2026-13")).toBeNull();
    expect(periodFromParam("soon")).toBeNull();
  });
});

describe("defaultCadences", () => {
  it("adds the period's own cadence to monthly and one-time lines", () => {
    expect([...defaultCadences("month")].sort()).toEqual(["MONTHLY", "ONCE"]);
    expect([...defaultCadences("quarter")].sort()).toEqual(["MONTHLY", "ONCE", "QUARTERLY"]);
    expect([...defaultCadences("year")].sort()).toEqual(["ANNUALLY", "MONTHLY", "ONCE", "QUARTERLY", "SEMIANNUALLY"]);
  });
});

describe("describeSyncResult", () => {
  it("summarizes a run, a run with no accounts, and failures", async () => {
    const { describeSyncResult } = await import("./sync-result");
    expect(describeSyncResult(JSON.stringify({ ok: true, accountsChecked: 1, txInserted: 3, txUpdated: 0, linked: 1 }))).toEqual({ ok: true, title: "Synced", detail: "3 new, 0 updated, 1 matched to schedules" });
    expect(describeSyncResult({ ok: true, accountsChecked: 0 })).toMatchObject({ ok: true, title: "No accounts linked to SimpleFIN yet" });
    expect(describeSyncResult({ ok: false, errors: ["bridge down"] })).toEqual({ ok: false, title: "Sync failed", detail: "bridge down" });
    expect(describeSyncResult(null, "Unauthorized")).toMatchObject({ ok: false, detail: "Unauthorized" });
  });
});

describe("half-year periods", () => {
  it("covers Jan–Jun / Jul–Dec, moves by halves and round-trips the URL form", () => {
    const today = "2026-12-04";
    expect(periodRange({ kind: "half", year: 2027, half: 1 }, today)).toMatchObject({ fromIso: "2027-01-01", toIso: "2027-06-30", label: "H1 2027" });
    expect(periodRange({ kind: "half", year: 2026, half: 2 }, today)).toMatchObject({ fromIso: "2026-07-01", toIso: "2026-12-31" });
    expect(periodContaining("half", today)).toEqual({ kind: "half", year: 2026, half: 2 });
    expect(shiftPeriod({ kind: "half", year: 2026, half: 2 }, 1)).toEqual({ kind: "half", year: 2027, half: 1 });
    expect(shiftPeriod({ kind: "half", year: 2026, half: 1 }, -1)).toEqual({ kind: "half", year: 2025, half: 2 });
    expect(periodToParam({ kind: "half", year: 2027, half: 2 })).toBe("2027-H2");
    expect(periodFromParam("2027-h1")).toEqual({ kind: "half", year: 2027, half: 1 });
    expect(switchKind({ kind: "month", year: 2027, month: 8 }, "half", today)).toEqual({ kind: "half", year: 2027, half: 2 });
    expect([...defaultCadences("half")].sort()).toEqual(["MONTHLY", "ONCE", "QUARTERLY", "SEMIANNUALLY"]);
    expect(defaultCadences("year").has("SEMIANNUALLY")).toBe(true);
  });

  it("budgets a half-yearly line per half: whole in a half, double in a year, a sixth in a month", async () => {
    const { budgetedForRange } = await import("./budget");
    const line = { id: "b", seriesId: "b", name: "Bonus", kind: "INCOME", amount: 12000, period: "SEMIANNUALLY", effectiveFrom: "2027-01-01" } as any;
    expect(budgetedForRange(line, { fromIso: "2027-01-01", toIso: "2027-06-30", label: "" })).toBe(12000);
    expect(budgetedForRange(line, { fromIso: "2027-01-01", toIso: "2027-12-31", label: "" })).toBe(24000);
    expect(budgetedForRange(line, { fromIso: "2027-03-01", toIso: "2027-03-31", label: "" })).toBe(2000);
  });
});
