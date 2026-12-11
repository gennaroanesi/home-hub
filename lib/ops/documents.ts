// Reading the document vault's metadata, for Janet and the API: never a
// document number or a file link (those need request_document_download,
// with Duo for sensitive documents, or the web / phone vault).

import { z } from "zod/v4";
import { documentIsSensitive } from "../documents";
import { getHouseholdTimezone } from "../household-settings";
import { todayIso } from "../finance/dates";
import { listAllPages } from "../list-all";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";
import { loadPeople } from "./tasks";

/* eslint-disable @typescript-eslint/no-explicit-any */

const DOC_TYPES = ["ID", "INSURANCE", "TAX", "MEDICAL", "TRAVEL", "FINANCIAL", "PROPERTY", "OTHER"] as const;
const DAY = 86_400_000;

const DocRow = z.object({
  id: z.string(),
  title: z.string(),
  type: z.string().nullable(),
  scope: z.string().nullable(),
  ownerName: z.string().nullable(),
  issuer: z.string().nullable(),
  issuedDate: z.string().nullable(),
  expiresDate: z.string().nullable(),
  daysUntilExpiry: z.number().nullable(),
  hasFile: z.boolean(),
  hasNumber: z.boolean(),
  sensitive: z.boolean(),
  trips: z.array(z.object({ id: z.string(), name: z.string() })).describe("Trips it's linked to (set_trip_links)"),
});

/** Every document, shaped without its number or file, with days to expiry counted from today in the household's time zone. */
async function vault(ctx: OpContext): Promise<{ docs: z.infer<typeof DocRow>[]; people: { id: string; name: string }[]; today: string }> {
  const M = ctx.client.models as any;
  const [rows, people, trips, tz] = await Promise.all([
    listAllPages<any>(M.homeDocument),
    loadPeople(ctx),
    listAllPages<any>(M.homeTrip),
    getHouseholdTimezone(ctx.client),
  ]);
  const today = todayIso(tz);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const docs = rows.map((d) => {
    const exp = typeof d.expiresDate === "string" ? d.expiresDate.slice(0, 10) : null;
    return {
      id: d.id,
      title: d.title,
      type: d.type ?? null,
      scope: d.scope ?? null,
      ownerName: d.ownerPersonId ? names.get(d.ownerPersonId) ?? null : null,
      issuer: d.issuer ?? null,
      issuedDate: d.issuedDate ?? null,
      expiresDate: exp,
      daysUntilExpiry: exp ? Math.round((Date.parse(exp) - Date.parse(today)) / DAY) : null,
      hasFile: !!d.s3Key,
      hasNumber: !!d.documentNumber,
      sensitive: documentIsSensitive(d),
      trips: trips.filter((t) => (t.documentIds ?? []).includes(d.id)).map((t) => ({ id: t.id, name: t.name })),
    };
  });
  return { docs, people, today };
}

export const listDocuments = defineOp({
  name: "list_documents",
  domain: "documents",
  access: "read",
  description:
    "List the household's vault documents with their metadata (title, type, owner, issuer, dates, the trips they're linked to). Never a document number or a file link: " +
    "for those use request_document_download (Duo for sensitive documents; `sensitive: false` ones, like floor plans or warranties, are released without it). " +
    "For 'what documents do we have' or 'find the passport'.",
  input: z.object({
    ownerName: z.string().optional().describe("Only documents owned by this person (case-insensitive). Omit for household ones and every owner."),
    type: z.enum(DOC_TYPES).optional(),
    expiringWithinDays: z.number().int().optional().describe("Only documents expiring within the next N days (already expired included)"),
  }),
  output: z.object({ documents: z.array(DocRow), count: z.number() }),
  async run(ctx, input) {
    const { docs, people } = await vault(ctx);
    let owners: Set<string> | null = null;
    if (input.ownerName?.trim()) {
      const q = input.ownerName.trim().toLowerCase();
      const match = people.filter((p) => p.name.toLowerCase() === q || p.name.toLowerCase().split(/\s+/)[0] === q);
      if (!match.length) throw new OpError(`No one called "${input.ownerName}"`);
      owners = new Set(match.map((p) => p.name));
    }
    const documents = docs
      .filter((d) => !input.type || d.type === input.type)
      .filter((d) => !owners || (!!d.ownerName && owners.has(d.ownerName)))
      .filter((d) => input.expiringWithinDays == null || (d.daysUntilExpiry != null && d.daysUntilExpiry <= input.expiringWithinDays))
      .sort((a, b) => String(a.ownerName ?? "").localeCompare(String(b.ownerName ?? "")) || a.title.localeCompare(b.title));
    return { documents, count: documents.length };
  },
});

export const getDocumentExpirations = defineOp({
  name: "get_document_expirations",
  domain: "documents",
  access: "read",
  description:
    "What's expiring: documents whose expiration is within the window (default 90 days; already expired ones included, with a negative daysUntilExpiry), soonest first. Metadata only, no numbers or file links.",
  input: z.object({ withinDays: z.number().int().optional().describe("Lookahead window in days. Default 90.") }),
  output: z.object({ documents: z.array(DocRow), count: z.number(), withinDays: z.number(), today: z.string() }),
  async run(ctx, input) {
    const withinDays = input.withinDays ?? 90;
    const { docs, today } = await vault(ctx);
    const documents = docs
      .filter((d) => d.daysUntilExpiry != null && d.daysUntilExpiry <= withinDays)
      .sort((a, b) => (a.daysUntilExpiry ?? 0) - (b.daysUntilExpiry ?? 0));
    return { documents, count: documents.length, withinDays, today };
  },
});

export const documentOps = [listDocuments, getDocumentExpirations] as const;
