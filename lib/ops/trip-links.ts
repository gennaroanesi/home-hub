// Vault documents and artifacts (notes) linked to a trip:
// `homeTrip.documentIds` / `homeTrip.noteIds`. An artifact can also belong
// to the trip outright (homeNote.parentType TRIP); a linked one keeps its
// own parent, so one city guide can sit on several trips. The phone's
// "Save for offline" starts from the linked documents (lib/trip-offline.ts).
// delete_document / delete_note drop removed ids (dropTripLinks).
//
// Document numbers never leave here: opening a sensitive document still
// goes through Duo (the document content API).

import { z } from "zod/v4";
import { listAllPages } from "../list-all";
import { documentIsSensitive } from "../documents";
import { notePreview } from "../note-search";
import { isPageNote, pageTitle } from "../note-page";
import { tripDocumentChoices } from "../trip-offline";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

const ids = (xs: (string | null)[] | null | undefined) => (xs ?? []).filter((x): x is string => !!x);

async function tripById(ctx: OpContext, tripId: string): Promise<any> {
  const { data } = await ctx.client.models.homeTrip.get({ id: tripId });
  if (!data) throw new OpError(`No trip with id ${tripId}`);
  return data;
}

const DocOut = z.object({
  id: z.string(),
  title: z.string(),
  type: z.string().nullable(),
  ownerPersonId: z.string().nullable(),
  expiresDate: z.string().nullable(),
  expiresBeforeTripEnds: z.boolean(),
  sensitive: z.boolean().describe("Opening it needs Duo (Face ID on the phone)"),
  hasFile: z.boolean(),
  hasNumber: z.boolean(),
});

const ArtifactOut = z.object({
  id: z.string(),
  title: z.string().nullable(),
  format: z.string(),
  preview: z.string(),
  via: z.enum(["TRIP", "LINKED"]).describe("TRIP = made on the trip; LINKED = an artifact linked to it (it may belong elsewhere too)"),
});

function docOut(d: any, tripEnd: string): z.infer<typeof DocOut> {
  return {
    id: d.id,
    title: d.title,
    type: d.type ?? null,
    ownerPersonId: d.ownerPersonId ?? null,
    expiresDate: d.expiresDate ?? null,
    expiresBeforeTripEnds: !!d.expiresDate && d.expiresDate < tripEnd,
    sensitive: documentIsSensitive(d),
    hasFile: !!d.s3Key,
    hasNumber: !!d.documentNumber,
  };
}

function artifactOut(n: any, via: "TRIP" | "LINKED"): z.infer<typeof ArtifactOut> {
  const page = isPageNote(n);
  return {
    id: n.id,
    title: n.title ?? (page ? pageTitle(n.content) : null) ?? null,
    format: page ? "PAGE" : "MARKDOWN",
    preview: page ? "" : notePreview(n.content ?? ""),
    via,
  };
}

export const listTripLinks = defineOp({
  name: "list_trip_links",
  domain: "trips",
  access: "read",
  description:
    "The vault documents (passports, IDs, insurance…) and artifacts (notes and pages) on a trip. Documents come without their numbers (opening a sensitive one needs Duo); `expiresBeforeTripEnds` flags one that runs out during the trip. `suggestedDocuments` are travel documents and IDs of the trip's people that aren't linked yet. Answers 'which documents do I need for Lisbon?', 'what's on the Seattle trip?'.",
  input: z.object({
    tripId: z.string(),
    withChoices: z.boolean().optional().describe("Also return every document and artifact (id + title only), for a picker"),
  }),
  output: z.object({
    trip: z.object({ id: z.string(), name: z.string(), startDate: z.string(), endDate: z.string() }),
    documents: z.array(DocOut),
    artifacts: z.array(ArtifactOut),
    suggestedDocuments: z.array(DocOut),
    choices: z
      .object({
        documents: z.array(z.object({ id: z.string(), title: z.string(), type: z.string().nullable(), sensitive: z.boolean() })),
        artifacts: z.array(z.object({ id: z.string(), title: z.string(), format: z.string() })),
      })
      .optional(),
  }),
  async run(ctx, { tripId, withChoices }) {
    const trip = await tripById(ctx, tripId);
    const [docs, notes] = await Promise.all([listAllPages<any>(ctx.client.models.homeDocument), listAllPages<any>(ctx.client.models.homeNote)]);
    const linkedDocs = new Set(ids(trip.documentIds));
    const linkedNotes = new Set(ids(trip.noteIds));
    const documents = docs.filter((d) => linkedDocs.has(d.id)).sort((a, b) => a.title.localeCompare(b.title));
    const own = notes.filter((n) => n.parentType === "TRIP" && n.parentId === tripId);
    const linked = notes.filter((n) => linkedNotes.has(n.id) && !own.some((o) => o.id === n.id));
    const byEdit = (a: any, b: any) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""));
    // Suggestions are the travel documents of the trip's people, whatever is linked already.
    const { picked } = tripDocumentChoices(docs, { ...trip, documentIds: [] });
    return {
      trip: { id: trip.id, name: trip.name, startDate: trip.startDate, endDate: trip.endDate },
      documents: documents.map((d) => docOut(d, trip.endDate)),
      artifacts: [...own.sort(byEdit).map((n) => artifactOut(n, "TRIP")), ...linked.sort(byEdit).map((n) => artifactOut(n, "LINKED"))],
      suggestedDocuments: docs.filter((d) => picked.includes(d.id) && !linkedDocs.has(d.id)).map((d) => docOut(d, trip.endDate)),
      ...(withChoices
        ? {
            choices: {
              documents: docs
                .map((d) => ({ id: d.id, title: d.title, type: d.type ?? null, sensitive: documentIsSensitive(d) }))
                .sort((a, b) => a.title.localeCompare(b.title)),
              artifacts: notes
                .filter((n) => !(n.parentType === "TRIP" && n.parentId === tripId))
                .map((n) => ({ id: n.id, title: artifactOut(n, "LINKED").title ?? "Untitled", format: isPageNote(n) ? "PAGE" : "MARKDOWN" }))
                .sort((a, b) => a.title.localeCompare(b.title)),
            },
          }
        : {}),
    };
  },
});

export const setTripLinks = defineOp({
  name: "set_trip_links",
  domain: "trips",
  access: "write",
  description:
    "Link vault documents and artifacts (notes / pages) to a trip, or unlink them. Linking doesn't move an artifact: it stays where it is and shows on the trip too. Unlinking never deletes anything. Find ids with list_documents / list_notes (or list_trip_links' suggestedDocuments).",
  input: z.object({
    tripId: z.string(),
    addDocumentIds: z.array(z.string()).optional(),
    removeDocumentIds: z.array(z.string()).optional(),
    addNoteIds: z.array(z.string()).optional().describe("Artifacts (notes) to link"),
    removeNoteIds: z.array(z.string()).optional(),
  }),
  output: z.object({ tripId: z.string(), documentIds: z.array(z.string()), noteIds: z.array(z.string()) }),
  async run(ctx, input) {
    const trip = await tripById(ctx, input.tripId);
    const check = async (model: string, list: string[] | undefined, what: string) => {
      for (const id of list ?? []) {
        const { data } = await ctx.client.models[model].get({ id });
        if (!data) throw new OpError(`No ${what} with id ${id}`);
      }
    };
    await check("homeDocument", input.addDocumentIds, "document");
    await check("homeNote", input.addNoteIds, "artifact");
    const apply = (current: string[], add?: string[], remove?: string[]) => {
      const gone = new Set(remove ?? []);
      return [...new Set([...current, ...(add ?? [])])].filter((id) => !gone.has(id));
    };
    const documentIds = apply(ids(trip.documentIds), input.addDocumentIds, input.removeDocumentIds);
    const noteIds = apply(ids(trip.noteIds), input.addNoteIds, input.removeNoteIds);
    const { errors } = await ctx.client.models.homeTrip.update({ id: trip.id, documentIds, noteIds });
    if (errors?.length) throw new Error(errors[0].message);
    return { tripId: trip.id, documentIds, noteIds };
  },
});

/** A deleted document / artifact leaves every trip that linked it. */
export async function dropTripLinks(ctx: OpContext, gone: { documentId?: string; noteId?: string }): Promise<void> {
  const trips = await listAllPages<any>(ctx.client.models.homeTrip);
  for (const t of trips) {
    const docs = ids(t.documentIds);
    const notes = ids(t.noteIds);
    const nextDocs = gone.documentId ? docs.filter((x) => x !== gone.documentId) : docs;
    const nextNotes = gone.noteId ? notes.filter((x) => x !== gone.noteId) : notes;
    if (nextDocs.length === docs.length && nextNotes.length === notes.length) continue;
    await ctx.client.models.homeTrip.update({ id: t.id, documentIds: nextDocs, noteIds: nextNotes });
  }
}

export const tripLinkOps = [listTripLinks, setTripLinks];
