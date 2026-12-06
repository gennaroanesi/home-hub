// A lab report (PDF or photo) → lab results, with Claude. Server-only: the
// agent Lambda runs it for the readLabReport mutation (the "Read a lab
// report" upload on /health and the phone's Health screen), then saves with
// saveLabResults (lib/lab-results.ts).

import Anthropic from "@anthropic-ai/sdk";
import { extractJson } from "./finance/inbound-mail";
import { normalizeLabReport, type LabReportFields } from "./lab-results";

export const LAB_REPORT_MODEL = "claude-sonnet-5-5";

export const LAB_REPORT_IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;

const PROMPT = `You are reading a medical lab report for a household's health records. Return ONLY a JSON object — no commentary, no markdown fences.

{
  "panel":       string | null,   // a short label for the set, e.g. "First-trimester labs", "CBC", "Glucose tolerance test"
  "collectedAt": "YYYY-MM-DD" | null,
  "resultedAt":  "YYYY-MM-DD" | null,
  "lab":         string | null,   // the lab or clinic that ran it
  "results": [
    {
      "testName":       string,          // as printed, e.g. "Hemoglobin", "Blood type", "Rubella IgG"
      "valueText":      string | null,   // the value exactly as printed: "11.8", "O+", "Negative", "Immune", "<0.5"
      "valueNum":       number | null,   // only when the value is a plain number
      "unit":           string | null,
      "referenceRange": string | null,   // as printed
      "flag":           "NORMAL" | "LOW" | "HIGH" | "ABNORMAL" | "POSITIVE" | "NEGATIVE" | "PENDING" | null,
      "notes":          string | null
    }
  ]
}

Rules:
- One entry per analyte on the report — every one, including ones still pending (flag PENDING, valueText null).
- Use the flag the report prints (H / L / A / abnormal marks). Don't compute one from the reference range yourself; with no printed flag, use NORMAL for a numeric value, POSITIVE / NEGATIVE when the value says so, else null.
- Never guess a value you can't read; leave it null.
- Dates in any format → YYYY-MM-DD; null when not shown.

If the file isn't a lab report or can't be read, return {"error": "<short reason>"} and nothing else.`;

let anthropic: Anthropic | null = null;

/** Never throws: { report } or { error }. */
export async function extractLabReport(file: Buffer, contentType: string): Promise<{ report: LabReportFields | null; error: string | null }> {
  if (contentType === "image/jpg") contentType = "image/jpeg";
  const isPdf = contentType === "application/pdf";
  const isImage = (LAB_REPORT_IMAGE_TYPES as readonly string[]).includes(contentType);
  if (!isPdf && !isImage) return { report: null, error: `Can't read a ${contentType} file: send a PDF or a photo` };
  anthropic ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const data = file.toString("base64");
  let text: string;
  try {
    const resp = await anthropic.messages.create({
      model: LAB_REPORT_MODEL,
      max_tokens: 8192,
      messages: [
        {
          role: "user",
          content: [
            isPdf
              ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
              : { type: "image", source: { type: "base64", media_type: contentType as (typeof LAB_REPORT_IMAGE_TYPES)[number], data } },
            { type: "text", text: PROMPT },
          ],
        },
      ],
    });
    text = resp.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
  } catch (err) {
    return { report: null, error: `Claude call failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  let parsed: unknown;
  try {
    parsed = extractJson(text);
  } catch (err) {
    return { report: null, error: `Couldn't read the extraction: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (parsed && typeof parsed === "object" && "error" in parsed) return { report: null, error: String((parsed as { error: unknown }).error) };
  const report = normalizeLabReport(parsed);
  if (!report.results.length) return { report: null, error: "No results found on the report" };
  return { report, error: null };
}
