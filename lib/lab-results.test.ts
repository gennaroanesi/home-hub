import { describe, expect, it } from "vitest";
import { labResultLines, normalizeLabReport, saveLabResults } from "./lab-results";

// A data client whose list applies `{ field: { eq } }` filters.
function fakeClient() {
  const tables: Record<string, Map<string, any>> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  let seq = 0;
  const model = (name: string) => {
    const t = (tables[name] ??= new Map());
    return {
      async create(row: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const saved = { id: `${name}-${++seq}`, ...row };
        t.set(saved.id, saved);
        return { data: saved };
      },
      async update(row: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
        const next = { ...t.get(row.id), ...row };
        t.set(row.id, next);
        return { data: next };
      },
      async list({ filter }: { filter?: Record<string, { eq: unknown }> } = {}) {
        const rows = [...t.values()].filter((r) => Object.entries(filter ?? {}).every(([k, v]) => r[k] === v.eq));
        return { data: rows, nextToken: null };
      },
    };
  };
  return { models: { homeLabResult: model("homeLabResult"), homeCareItem: model("homeCareItem") }, tables };
}

describe("normalizeLabReport", () => {
  it("keeps rows with a test name, valid flags and dates only", () => {
    const r = normalizeLabReport({
      panel: " CBC ",
      collectedAt: "2026-10-12",
      resultedAt: "Oct 14",
      results: [
        { testName: "Hemoglobin", valueNum: 11.8, unit: "g/dL", flag: "low" },
        { testName: "Blood type", valueText: "O+", flag: "weird" },
        { valueText: "no name" },
      ],
    });
    expect(r.panel).toBe("CBC");
    expect(r.collectedAt).toBe("2026-10-12");
    expect(r.resultedAt).toBeNull();
    expect(r.results).toEqual([
      { testName: "Hemoglobin", valueText: "11.8", valueNum: 11.8, unit: "g/dL", referenceRange: null, flag: "LOW", notes: null },
      { testName: "Blood type", valueText: "O+", valueNum: null, unit: null, referenceRange: null, flag: null, notes: null },
    ]);
  });
});

describe("saveLabResults", () => {
  it("fills a pending row in place and adds the rest", async () => {
    const client = fakeClient();
    const { data: pending } = await client.models.homeLabResult.create({ personId: "p1", testName: "GBS", flag: "PENDING" });
    const out = await saveLabResults(client, {
      personId: "p1",
      results: [
        { testName: "gbs", valueText: "Negative", flag: "NEGATIVE" },
        { testName: "Hemoglobin", valueNum: 12.1, unit: "g/dL", flag: "NORMAL" },
      ],
      collectedAt: "2027-02-01",
      createdBy: "upload",
      today: "2027-02-03",
    });
    expect(out.saved.map((s) => [s.testName, s.updated])).toEqual([
      ["GBS", true],
      ["Hemoglobin", false],
    ]);
    expect(client.tables.homeLabResult.get(pending.id)).toMatchObject({ valueText: "Negative", flag: "NEGATIVE", collectedAt: "2027-02-01" });
    expect(client.tables.homeLabResult.size).toBe(2);
  });

  it("closes the timeline item only when nothing is pending", async () => {
    const client = fakeClient();
    const { data: item } = await client.models.homeCareItem.create({ title: "Glucose test", status: "SCHEDULED" });
    const first = await saveLabResults(client, {
      personId: "p1",
      careItemId: item.id,
      results: [{ testName: "Glucose 1h", valueNum: 120, flag: "NORMAL" }, { testName: "Glucose 3h", flag: "PENDING" }],
      createdBy: "upload",
      today: "2027-01-20",
    });
    expect(first.careItemStatus).toBe("SCHEDULED");
    const second = await saveLabResults(client, {
      personId: "p1",
      careItemId: item.id,
      results: [{ testName: "Glucose 3h", valueNum: 130, flag: "NORMAL" }],
      resultedAt: "2027-01-22",
      createdBy: "upload",
      today: "2027-01-23",
    });
    expect(second.careItemStatus).toBe("DONE");
    expect(client.tables.homeCareItem.get(item.id)).toMatchObject({ status: "DONE", completedAt: "2027-01-22" });
  });
});

describe("labResultLines", () => {
  it("shows the value, unit and any flag but NORMAL", () => {
    expect(labResultLines([
      { testName: "Hemoglobin", valueText: "11.8", unit: "g/dL", flag: "LOW" },
      { testName: "Blood type", valueText: "O+", flag: "NORMAL" },
      { testName: "GBS", flag: "PENDING" },
    ])).toEqual(["Hemoglobin 11.8 g/dL (LOW)", "Blood type O+", "GBS — (PENDING)"]);
  });
});
