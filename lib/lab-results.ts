// Saving lab results, shared by Janet's record_lab_results and the
// "Read a lab report" upload on /health and the phone's Health screen
// (lib/lab-report-extract.ts reads the report; this saves what it found).
//
// Rules: one row per analyte; a PENDING row with the same test name is filled
// in place instead of duplicated; results linked to a timeline item close it
// (DONE) once none of its results are pending, else it stays SCHEDULED.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DataClient = any;

export const LAB_FLAGS = ["NORMAL", "LOW", "HIGH", "ABNORMAL", "POSITIVE", "NEGATIVE", "PENDING"] as const;
export type LabFlag = (typeof LAB_FLAGS)[number];

export interface LabResultInput {
  testName: string;
  valueText?: string | null;
  valueNum?: number | null;
  unit?: string | null;
  referenceRange?: string | null;
  flag?: string | null;
  notes?: string | null;
}

export interface LabReportFields {
  panel?: string | null;
  collectedAt?: string | null;
  resultedAt?: string | null;
  lab?: string | null;
  results: LabResultInput[];
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Clean what Claude (or a caller) returned: drops rows without a test name, unknown flags and bad dates. */
export function normalizeLabReport(raw: unknown): LabReportFields {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const date = (v: unknown) => {
    const s = str(v);
    return s && YMD.test(s) ? s : null;
  };
  const rows = Array.isArray(o.results) ? o.results : [];
  const results: LabResultInput[] = [];
  for (const r of rows) {
    const x = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const testName = str(x.testName);
    if (!testName) continue;
    const num = typeof x.valueNum === "number" && Number.isFinite(x.valueNum) ? x.valueNum : null;
    const flag = str(x.flag)?.toUpperCase() ?? null;
    results.push({
      testName,
      valueText: str(x.valueText) ?? (num != null ? String(num) : null),
      valueNum: num,
      unit: str(x.unit),
      referenceRange: str(x.referenceRange),
      flag: flag && (LAB_FLAGS as readonly string[]).includes(flag) ? flag : null,
      notes: str(x.notes),
    });
  }
  return { panel: str(o.panel), collectedAt: date(o.collectedAt), resultedAt: date(o.resultedAt), lab: str(o.lab), results };
}

export interface SaveLabResultsResult {
  saved: Array<{ id: string; testName: string; updated: boolean }>;
  careItemStatus: "SCHEDULED" | "DONE" | null;
  error?: string;
}

export async function saveLabResults(
  client: DataClient,
  opts: LabReportFields & {
    personId: string;
    visitId?: string | null;
    careItemId?: string | null;
    documentId?: string | null;
    createdBy: string;
    /** YYYY-MM-DD, for a timeline item closed without a report date. */
    today: string;
  },
): Promise<SaveLabResultsResult> {
  const { data: pending } = await client.models.homeLabResult.list({
    filter: { personId: { eq: opts.personId }, flag: { eq: "PENDING" } },
    limit: 500,
  });

  const saved: SaveLabResultsResult["saved"] = [];
  for (const r of opts.results) {
    const fields = {
      testName: r.testName,
      valueText: r.valueText ?? (r.valueNum != null ? String(r.valueNum) : null),
      valueNum: typeof r.valueNum === "number" ? r.valueNum : null,
      unit: r.unit ?? null,
      referenceRange: r.referenceRange ?? null,
      flag: r.flag ?? null,
      notes: r.notes ?? null,
      ...(opts.visitId ? { visitId: opts.visitId } : {}),
      ...(opts.careItemId ? { careItemId: opts.careItemId } : {}),
      ...(opts.panel ? { panel: opts.panel } : {}),
      ...(opts.collectedAt ? { collectedAt: opts.collectedAt } : {}),
      ...(opts.resultedAt ? { resultedAt: opts.resultedAt } : {}),
      ...(opts.lab ? { lab: opts.lab } : {}),
      ...(opts.documentId ? { documentId: opts.documentId } : {}),
    };
    const existing = ((pending ?? []) as Array<{ id: string; testName: string }>).find(
      (p) => p.testName.toLowerCase() === r.testName.toLowerCase(),
    );
    if (existing) {
      // Keep the pending row's own name ("GBS" stays "GBS" when the report says "gbs").
      const { testName: _name, ...rest } = fields; // eslint-disable-line @typescript-eslint/no-unused-vars
      const { data } = await client.models.homeLabResult.update({ id: existing.id, ...rest });
      if (data) saved.push({ id: data.id, testName: data.testName, updated: true });
    } else {
      const { data, errors } = await client.models.homeLabResult.create({ personId: opts.personId, ...fields, createdBy: opts.createdBy });
      if (errors?.length) return { saved, careItemStatus: null, error: errors[0].message };
      if (data) saved.push({ id: data.id, testName: data.testName, updated: false });
    }
  }

  let careItemStatus: SaveLabResultsResult["careItemStatus"] = null;
  if (opts.careItemId) {
    const { data: linked } = await client.models.homeLabResult.list({ filter: { careItemId: { eq: opts.careItemId } }, limit: 200 });
    careItemStatus = ((linked ?? []) as Array<{ flag?: string | null }>).some((l) => l.flag === "PENDING") ? "SCHEDULED" : "DONE";
    await client.models.homeCareItem.update({
      id: opts.careItemId,
      status: careItemStatus,
      ...(careItemStatus === "DONE" ? { completedAt: opts.resultedAt ?? opts.collectedAt ?? opts.today } : {}),
    });
  }
  return { saved, careItemStatus };
}

/** "Hemoglobin 11.8 g/dL (LOW)" lines for a summary. */
export function labResultLines(results: LabResultInput[]): string[] {
  return results.map((r) => {
    const value = [r.valueText ?? (r.valueNum != null ? String(r.valueNum) : "—"), r.unit].filter(Boolean).join(" ");
    const flag = r.flag && r.flag !== "NORMAL" ? ` (${r.flag})` : "";
    return `${r.testName} ${value}${flag}`;
  });
}
