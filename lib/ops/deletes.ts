// One delete per kind of record that owns other records or files, shared by
// every surface (web and phone through callOp, Janet, the API, `hh`). A
// screen never deletes these rows itself: each used to do its own cleanup and
// the phone's missed steps (a trip's notes and reminders, a document's file).
//
// What each delete takes with it:
// - its own children (legs, reservations, items, occurrences, album links…),
// - the notes, reminders, attachments (row + file) and checklists hanging off it,
// - references from records that outlive it are cleared, not deleted
//   (a calendar day's or an event's trip, an album's cover photo).

import { z } from "zod/v4";
import { eventEditable } from "../calendar-feeds";
import { cameraThumbKey } from "../cameras";
import { listAllPages } from "../list-all";
import { cascadeDeleteNotesFor } from "../note-parent";
import { inHousehold } from "../people";
import { cascadeDeleteRemindersFor } from "../reminder-parent";
import type { OpContext } from "./context";
import { dropTripLinks } from "./trip-links";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

type Row = { id: string; [field: string]: any };

/** Where a record's own files may live; a key elsewhere is never deleted by these ops. */
const FILE_PREFIXES = ["home/documents/", "home/attachments/", "home/photos/", "home/wardrobe/", "home/cameras/"];

async function rows(ctx: OpContext, model: string, filter: Record<string, unknown>): Promise<Row[]> {
  return listAllPages<Row>(ctx.client.models[model], { filter });
}

async function deleteRow(ctx: OpContext, model: string, id: string): Promise<void> {
  const { errors } = await ctx.client.models[model].delete({ id });
  if (errors?.length) throw new Error(`${model} ${id}: ${errors[0].message}`);
}

async function deleteAll(ctx: OpContext, model: string, filter: Record<string, unknown>): Promise<number> {
  const found = await rows(ctx, model, filter);
  for (const r of found) await deleteRow(ctx, model, r.id);
  return found.length;
}

/** Deletes a file under one of FILE_PREFIXES. Best effort: a file left behind never blocks the delete. */
async function deleteFile(ctx: OpContext, key: string | null | undefined): Promise<boolean> {
  if (!key || !FILE_PREFIXES.some((p) => key.startsWith(p)) || !ctx.storage.deleteObject) return false;
  try {
    await ctx.storage.deleteObject(key);
    return true;
  } catch (err) {
    console.warn(`[deletes] couldn't delete ${key}:`, err);
    return false;
  }
}

/** Attachment rows of `parentId` and their files (a file another attachment still uses stays). */
async function deleteAttachmentsFor(ctx: OpContext, parentId: string): Promise<number> {
  const found = await rows(ctx, "homeAttachment", { parentId: { eq: parentId } });
  for (const a of found) {
    await deleteRow(ctx, "homeAttachment", a.id);
    const shared = await rows(ctx, "homeAttachment", { s3Key: { eq: a.s3Key } });
    if (!shared.length) await deleteFile(ctx, a.s3Key);
  }
  return found.length;
}

async function deleteChecklist(ctx: OpContext, checklistId: string): Promise<number> {
  const items = await deleteAll(ctx, "homeChecklistItem", { checklistId: { eq: checklistId } });
  await deleteRow(ctx, "homeChecklist", checklistId);
  return items;
}

async function deleteChecklistsFor(ctx: OpContext, entityId: string): Promise<number> {
  const lists = await rows(ctx, "homeChecklist", { entityId: { eq: entityId } });
  for (const l of lists) await deleteChecklist(ctx, l.id);
  return lists.length;
}

/** Notes, reminders, attachments and checklists hanging off a record. */
export async function deleteHangingOff(ctx: OpContext, id: string): Promise<{ attachments: number; checklists: number }> {
  await cascadeDeleteRemindersFor(ctx.client, id);
  await cascadeDeleteNotesFor(ctx.client, id);
  const attachments = await deleteAttachmentsFor(ctx, id);
  const checklists = await deleteChecklistsFor(ctx, id);
  return { attachments, checklists };
}

async function mustGet(ctx: OpContext, model: string, id: string, what: string): Promise<Row> {
  const { data } = await ctx.client.models[model].get({ id });
  if (!data) throw new OpError(`No ${what} with id ${id}`);
  return data;
}

const Done = z.object({ deleted: z.object({ id: z.string(), name: z.string().nullable() }) });

export const deleteNote = defineOp({
  name: "delete_note",
  domain: "notes",
  access: "write",
  description: "Delete an artifact (a note or page) for good; it also leaves the trips it was linked to. Confirm with the user first.",
  input: z.object({ noteId: z.string() }),
  output: Done,
  async run(ctx, { noteId }) {
    const note = await mustGet(ctx, "homeNote", noteId, "artifact");
    await dropTripLinks(ctx, { noteId });
    await deleteRow(ctx, "homeNote", noteId);
    return { deleted: { id: noteId, name: note.title ?? null } };
  },
});

export const deleteTrip = defineOp({
  name: "delete_trip",
  domain: "trips",
  access: "write",
  description:
    "Delete a trip for good with its legs, reservations, checklists, notes, reminders, attachments and trip-looks plans. " +
    "Calendar events, days, spend groups and albums linked to it stay, unlinked. Confirm with the user first.",
  input: z.object({ tripId: z.string() }),
  output: Done.extend({ legsDeleted: z.number(), reservationsDeleted: z.number(), checklistsDeleted: z.number() }),
  async run(ctx, { tripId }) {
    const trip = await mustGet(ctx, "homeTrip", tripId, "trip");
    const legs = await rows(ctx, "homeTripLeg", { tripId: { eq: tripId } });
    const reservations = await rows(ctx, "homeTripReservation", { tripId: { eq: tripId } });
    for (const leg of legs) {
      await deleteHangingOff(ctx, leg.id);
      await deleteRow(ctx, "homeTripLeg", leg.id);
    }
    for (const r of reservations) {
      await deleteHangingOff(ctx, r.id);
      await deleteRow(ctx, "homeTripReservation", r.id);
    }
    const { checklists } = await deleteHangingOff(ctx, tripId);
    await deleteAll(ctx, "homeWardrobeTripPlan", { tripId: { eq: tripId } });
    for (const model of ["homeCalendarEvent", "homeCalendarDay", "homeFinanceSpendGroup"]) {
      for (const r of await rows(ctx, model, { tripId: { eq: tripId } })) {
        await ctx.client.models[model].update({ id: r.id, tripId: null });
      }
    }
    for (const album of await rows(ctx, "homeAlbum", { tripIds: { contains: tripId } })) {
      await ctx.client.models.homeAlbum.update({ id: album.id, tripIds: (album.tripIds ?? []).filter((t: string | null) => t && t !== tripId) });
    }
    await deleteRow(ctx, "homeTrip", tripId);
    return {
      deleted: { id: tripId, name: trip.name ?? null },
      legsDeleted: legs.length,
      reservationsDeleted: reservations.length,
      checklistsDeleted: checklists,
    };
  },
});

export const deleteDocument = defineOp({
  name: "delete_document",
  domain: "documents",
  access: "sensitive",
  description: "Delete a document for good: its stored file, its checklists and the record.",
  input: z.object({ documentId: z.string() }),
  output: Done.extend({ fileDeleted: z.boolean() }),
  async run(ctx, { documentId }) {
    const doc = await mustGet(ctx, "homeDocument", documentId, "document");
    await deleteChecklistsFor(ctx, documentId);
    await dropTripLinks(ctx, { documentId });
    await deleteRow(ctx, "homeDocument", documentId);
    const fileDeleted = await deleteFile(ctx, doc.s3Key);
    return { deleted: { id: documentId, name: doc.title ?? null }, fileDeleted };
  },
});

export const deleteDocumentFile = defineOp({
  name: "delete_document_file",
  domain: "documents",
  access: "sensitive",
  description: "Delete a document's old stored file after it was replaced (the record now points at a new file). Refuses the file the record still uses.",
  input: z.object({ documentId: z.string(), s3Key: z.string() }),
  output: z.object({ fileDeleted: z.boolean() }),
  async run(ctx, { documentId, s3Key }) {
    const doc = await mustGet(ctx, "homeDocument", documentId, "document");
    if (doc.s3Key === s3Key) throw new OpError("That's the document's current file");
    if (!s3Key.startsWith("home/documents/")) throw new OpError("Not a document file");
    return { fileDeleted: await deleteFile(ctx, s3Key) };
  },
});

export const deleteTask = defineOp({
  name: "delete_task",
  domain: "tasks",
  access: "write",
  description: "Delete a task for good (with its occurrences, notes, reminders, attachments and checklists). Only when the user wants it gone; finishing a task is complete_task. Confirm with the user first.",
  input: z.object({ taskId: z.string() }),
  output: Done,
  async run(ctx, { taskId }) {
    const task = await mustGet(ctx, "homeTask", taskId, "task");
    await deleteAll(ctx, "homeTaskOccurrence", { taskId: { eq: taskId } });
    await deleteHangingOff(ctx, taskId);
    await deleteRow(ctx, "homeTask", taskId);
    return { deleted: { id: taskId, name: task.title ?? null } };
  },
});

export const deleteEvent = defineOp({
  name: "delete_event",
  domain: "calendar",
  access: "write",
  description:
    "Delete a calendar event (with its notes, reminders, attachments and checklists). Refuses events from a read-only calendar feed; " +
    "events on a two-way calendar are removed there too. Confirm with the user first.",
  input: z.object({ eventId: z.string() }),
  output: Done,
  async run(ctx, { eventId }) {
    const ev = await mustGet(ctx, "homeCalendarEvent", eventId, "event");
    if (ev.feedId) {
      const { data: feed } = await ctx.client.models.homeCalendarFeed.get({ id: ev.feedId });
      if (feed && !eventEditable({ feedId: ev.feedId }, [feed])) throw new OpError(`"${ev.title}" comes from the read-only calendar "${feed.name}"; delete it there`);
    }
    await deleteHangingOff(ctx, eventId);
    for (const model of ["homeMedicalVisit", "homeCareItem"]) {
      for (const r of await rows(ctx, model, { eventId: { eq: eventId } })) {
        await ctx.client.models[model].update({ id: r.id, eventId: null });
      }
    }
    await deleteRow(ctx, "homeCalendarEvent", eventId);
    return { deleted: { id: eventId, name: ev.title ?? null } };
  },
});

export const deleteChecklistOp = defineOp({
  name: "delete_checklist",
  domain: "checklists",
  access: "write",
  description: "Delete a checklist (or template) and all its items. Confirm with the user first.",
  input: z.object({ checklistId: z.string() }),
  output: Done.extend({ itemsDeleted: z.number() }),
  async run(ctx, { checklistId }) {
    const list = await mustGet(ctx, "homeChecklist", checklistId, "checklist");
    const itemsDeleted = await deleteChecklist(ctx, checklistId);
    return { deleted: { id: checklistId, name: list.name ?? null }, itemsDeleted };
  },
});

export const deleteShoppingList = defineOp({
  name: "delete_shopping_list",
  domain: "shopping",
  access: "write",
  description: "Delete a shopping list and all its items for good. Prefer archive_shopping_list unless the user says delete.",
  input: z.object({ listId: z.string() }),
  output: Done.extend({ itemsDeleted: z.number() }),
  async run(ctx, { listId }) {
    const list = await mustGet(ctx, "homeShoppingList", listId, "shopping list");
    const itemsDeleted = await deleteAll(ctx, "homeShoppingItem", { listId: { eq: listId } });
    await deleteRow(ctx, "homeShoppingList", listId);
    return { deleted: { id: listId, name: list.name ?? null }, itemsDeleted };
  },
});

export const deleteContact = defineOp({
  name: "delete_contact",
  domain: "contacts",
  access: "write",
  description: "Delete a contact (someone outside the household), their relationships and the files attached to them; their photo tags are unlinked. Household members can't be deleted here.",
  input: z.object({ personId: z.string() }),
  output: Done,
  async run(ctx, { personId }) {
    const person = await mustGet(ctx, "homePerson", personId, "person");
    if (inHousehold({ groups: person.groups })) throw new OpError(`${person.name} is in the household; manage them on the People admin page`);
    await deleteAll(ctx, "homePersonRelationship", { personId: { eq: personId } });
    await deleteAll(ctx, "homePersonRelationship", { relatedPersonId: { eq: personId } });
    for (const f of await rows(ctx, "homePhotoFace", { personId: { eq: personId } })) {
      await ctx.client.models.homePhotoFace.update({ id: f.id, personId: null });
    }
    await deleteHangingOff(ctx, personId);
    await deleteRow(ctx, "homePerson", personId);
    return { deleted: { id: personId, name: person.name ?? null } };
  },
});

export const deleteAlbum = defineOp({
  name: "delete_album",
  domain: "photos",
  access: "write",
  description: "Delete a photo album. Its photos stay in the library.",
  input: z.object({ albumId: z.string() }),
  output: Done,
  async run(ctx, { albumId }) {
    const album = await mustGet(ctx, "homeAlbum", albumId, "album");
    await deleteAll(ctx, "homeAlbumPhoto", { albumId: { eq: albumId } });
    await deleteRow(ctx, "homeAlbum", albumId);
    return { deleted: { id: albumId, name: album.name ?? null } };
  },
});

export const deletePhotos = defineOp({
  name: "delete_photos",
  domain: "photos",
  access: "write",
  description: "Delete photos for good: from every album, their face tags and the stored image. Confirm with the user first.",
  input: z.object({ photoIds: z.array(z.string()).min(1).max(500) }),
  output: z.object({ deleted: z.array(z.string()), filesDeleted: z.number() }),
  async run(ctx, { photoIds }) {
    const deleted: string[] = [];
    let filesDeleted = 0;
    for (const photoId of photoIds) {
      const { data: photo } = await ctx.client.models.homePhoto.get({ id: photoId });
      if (!photo) continue;
      await deleteAll(ctx, "homeAlbumPhoto", { photoId: { eq: photoId } });
      await deleteAll(ctx, "homePhotoFace", { photoId: { eq: photoId } });
      for (const a of await rows(ctx, "homeAlbum", { coverPhotoId: { eq: photoId } })) {
        await ctx.client.models.homeAlbum.update({ id: a.id, coverPhotoId: null });
      }
      await deleteRow(ctx, "homePhoto", photoId);
      deleted.push(photoId);
      const shared = await rows(ctx, "homePhoto", { s3key: { eq: photo.s3key } });
      if (!shared.length && (await deleteFile(ctx, photo.s3key))) filesDeleted++;
    }
    return { deleted, filesDeleted };
  },
});

export const deleteInvoice = defineOp({
  name: "delete_invoice",
  domain: "finance",
  access: "write",
  description: "Delete an invoice and its links to payments; inventory items it was the receipt for are unlinked. The stored PDF is kept.",
  input: z.object({ invoiceId: z.string() }),
  output: Done,
  async run(ctx, { invoiceId }) {
    const inv = await mustGet(ctx, "homeInvoice", invoiceId, "invoice");
    await deleteAll(ctx, "homeInvoiceLink", { invoiceId: { eq: invoiceId } });
    for (const model of ["homeInventoryItem", "homePrivateInventoryItem"] as const) {
      if (!(ctx.client.models as any)[model]) continue;
      for (const r of await rows(ctx, model, { invoiceId: { eq: invoiceId } })) {
        await (ctx.client.models as any)[model].update({ id: r.id, invoiceId: null });
      }
    }
    await deleteRow(ctx, "homeInvoice", invoiceId);
    return { deleted: { id: invoiceId, name: inv.vendor ?? inv.invoiceNumber ?? null } };
  },
});

export const deletePaycheck = defineOp({
  name: "delete_paycheck",
  domain: "finance",
  access: "write",
  description: "Delete a paycheck. An emailed stub it came from is unlinked (kept in the inbox). The stored PDF is kept.",
  input: z.object({ paycheckId: z.string() }),
  output: Done,
  async run(ctx, { paycheckId }) {
    const pc = await mustGet(ctx, "homePaycheck", paycheckId, "paycheck");
    for (const r of await rows(ctx, "homePaycheckInbox", { paycheckId: { eq: paycheckId } })) {
      await ctx.client.models.homePaycheckInbox.update({ id: r.id, paycheckId: null });
    }
    await deleteRow(ctx, "homePaycheck", paycheckId);
    return { deleted: { id: paycheckId, name: [pc.employer, pc.payDate].filter(Boolean).join(" ") || null } };
  },
});

export const deleteAttachment = defineOp({
  name: "delete_attachment",
  domain: "attachments",
  access: "write",
  description: "Delete one attachment by its ID, with its file (kept when another attachment still uses it).",
  input: z.object({ attachmentId: z.string() }),
  output: Done.extend({ fileDeleted: z.boolean() }),
  async run(ctx, { attachmentId }) {
    const a = await mustGet(ctx, "homeAttachment", attachmentId, "attachment");
    await deleteRow(ctx, "homeAttachment", attachmentId);
    const shared = a.s3Key ? await rows(ctx, "homeAttachment", { s3Key: { eq: a.s3Key } }) : [];
    const fileDeleted = !shared.length && (await deleteFile(ctx, a.s3Key));
    return { deleted: { id: attachmentId, name: a.caption || a.filename || null }, fileDeleted };
  },
});

export const deleteWardrobeItem = defineOp({
  name: "delete_wardrobe_item",
  domain: "wardrobe",
  access: "write",
  description:
    "Delete a piece from someone's wardrobe by its ID, with its photos. Looks and trip plans that use it keep their other pieces; past wears and try-ons stay as history.",
  input: z.object({ itemId: z.string() }),
  output: Done.extend({ looksChanged: z.number(), photosDeleted: z.number() }),
  async run(ctx, { itemId }) {
    const item = await mustGet(ctx, "homeWardrobeItem", itemId, "wardrobe item");
    const without = (ids: (string | null)[] | null | undefined) => (ids ?? []).filter((id) => id && id !== itemId);
    const looks = await rows(ctx, "homeWardrobeLook", { itemIds: { contains: itemId } });
    for (const l of looks) await ctx.client.models.homeWardrobeLook.update({ id: l.id, itemIds: without(l.itemIds) });
    const plans = await rows(ctx, "homeWardrobeTripPlan", { personId: { eq: item.ownerPersonId } });
    for (const p of plans) {
      const lists = ["packItemIds", "packedItemIds", "pickedItemIds"] as const;
      if (!lists.some((k) => (p[k] ?? []).includes(itemId))) continue;
      const patch: Record<string, unknown> = Object.fromEntries(lists.map((k) => [k, without(p[k])]));
      const copies = typeof p.pickedCopies === "string" ? JSON.parse(p.pickedCopies) : p.pickedCopies;
      if (copies && typeof copies === "object" && itemId in copies) {
        delete copies[itemId];
        patch.pickedCopies = JSON.stringify(copies);
      }
      await ctx.client.models.homeWardrobeTripPlan.update({ id: p.id, ...patch });
    }
    await deleteRow(ctx, "homeWardrobeItem", itemId);
    let photosDeleted = 0;
    for (const key of (item.imageKeys ?? []).filter(Boolean)) {
      // A photo another piece still shows (a duplicated item) stays.
      if ((await rows(ctx, "homeWardrobeItem", { imageKeys: { contains: key } })).length) continue;
      if (await deleteFile(ctx, key)) photosDeleted++;
    }
    return { deleted: { id: itemId, name: item.name ?? null }, looksChanged: looks.length, photosDeleted };
  },
});

export const deleteWardrobeLook = defineOp({
  name: "delete_wardrobe_look",
  domain: "wardrobe",
  access: "write",
  description: "Delete a saved look by its ID. Its pieces stay in the wardrobe.",
  input: z.object({ lookId: z.string() }),
  output: Done,
  async run(ctx, { lookId }) {
    const look = await mustGet(ctx, "homeWardrobeLook", lookId, "look");
    await deleteHangingOff(ctx, lookId);
    await deleteRow(ctx, "homeWardrobeLook", lookId);
    return { deleted: { id: lookId, name: look.title ?? null } };
  },
});

export const deleteFinanceTransaction = defineOp({
  name: "delete_finance_transaction",
  domain: "finance",
  access: "write",
  description:
    "Delete a stored transaction by its ID (one added by hand or imported; the bank sync brings back one SimpleFIN still reports). " +
    "Its invoice links go, a loan payment recorded from it by the sync goes, a payment entered by hand just loses the link.",
  input: z.object({ transactionId: z.string() }),
  output: Done.extend({ invoiceLinksRemoved: z.number(), loanPaymentsRemoved: z.number() }),
  async run(ctx, { transactionId }) {
    const tx = await mustGet(ctx, "homeFinanceTransaction", transactionId, "transaction");
    const invoiceLinksRemoved = await deleteAll(ctx, "homeInvoiceLink", { transactionId: { eq: transactionId } });
    let loanPaymentsRemoved = 0;
    for (const p of await rows(ctx, "homeFinanceLoanPayment", { transactionId: { eq: transactionId } })) {
      if (p.source === "BANK") {
        await deleteRow(ctx, "homeFinanceLoanPayment", p.id);
        loanPaymentsRemoved++;
      } else await ctx.client.models.homeFinanceLoanPayment.update({ id: p.id, transactionId: null });
    }
    for (const r of await rows(ctx, "homeFinancePositionReview", { transactionId: { eq: transactionId } }))
      await ctx.client.models.homeFinancePositionReview.update({ id: r.id, transactionId: null });
    await deleteHangingOff(ctx, transactionId);
    await deleteRow(ctx, "homeFinanceTransaction", transactionId);
    return { deleted: { id: transactionId, name: tx.description ?? null }, invoiceLinksRemoved, loanPaymentsRemoved };
  },
});

export const deleteFinanceSpendGroup = defineOp({
  name: "delete_finance_spend_group",
  domain: "finance",
  access: "write",
  description: "Delete a spend group by its ID. Its transactions, scheduled transactions and invoices are untagged (transactions count in the budget again), not deleted.",
  input: z.object({ spendGroupId: z.string() }),
  output: Done.extend({ untagged: z.number() }),
  async run(ctx, { spendGroupId }) {
    const g = await mustGet(ctx, "homeFinanceSpendGroup", spendGroupId, "spend group");
    let untagged = 0;
    for (const model of ["homeFinanceTransaction", "homeFinanceRecurring", "homeInvoice"]) {
      for (const r of await rows(ctx, model, { spendGroupId: { eq: spendGroupId } })) {
        const patch: Record<string, unknown> = { id: r.id, spendGroupId: null };
        if (model === "homeFinanceTransaction") patch.outOfBudget = null; // only a group keeps a row out of the budget
        const u = await ctx.client.models[model].update(patch);
        if (u.errors?.length) throw new Error(`${model} ${r.id}: ${u.errors[0].message}`);
        untagged++;
      }
    }
    await deleteHangingOff(ctx, spendGroupId);
    await deleteRow(ctx, "homeFinanceSpendGroup", spendGroupId);
    return { deleted: { id: spendGroupId, name: g.name ?? null }, untagged };
  },
});

/** A pet's medication or vaccine, with its reminders (one per drug), notes and attachments. */
async function deletePetRecord(ctx: OpContext, model: string, id: string, what: string) {
  const row = await mustGet(ctx, model, id, what);
  await deleteHangingOff(ctx, id);
  await deleteRow(ctx, model, id);
  return { deleted: { id, name: row.name ?? null } };
}

export const deletePetMedication = defineOp({
  name: "delete_pet_medication",
  domain: "pets",
  access: "write",
  description: "Delete a pet's medication by its ID, with its reminders, notes and attachments.",
  input: z.object({ medicationId: z.string() }),
  output: Done,
  run: (ctx, { medicationId }) => deletePetRecord(ctx, "homePetMedication", medicationId, "medication"),
});

export const deletePetVaccine = defineOp({
  name: "delete_pet_vaccine",
  domain: "pets",
  access: "write",
  description: "Delete a pet's vaccine record by its ID, with its reminders, notes and attachments.",
  input: z.object({ vaccineId: z.string() }),
  output: Done,
  run: (ctx, { vaccineId }) => deletePetRecord(ctx, "homePetVaccine", vaccineId, "vaccine"),
});

export const deleteConversation = defineOp({
  name: "delete_conversation",
  domain: "agent",
  access: "write",
  description: "Delete a chat with Janet by its conversation ID, with its messages.",
  input: z.object({ conversationId: z.string() }),
  output: Done.extend({ messagesDeleted: z.number() }),
  async run(ctx, { conversationId }) {
    const c = await mustGet(ctx, "homeConversation", conversationId, "conversation");
    const messagesDeleted = await deleteAll(ctx, "homeAgentMessage", { conversationId: { eq: conversationId } });
    await deleteRow(ctx, "homeConversation", conversationId);
    return { deleted: { id: conversationId, name: c.title ?? null }, messagesDeleted };
  },
});

export const deleteBusiness = defineOp({
  name: "delete_business",
  domain: "contacts",
  access: "write",
  description: "Delete a business / service provider from the contacts by its ID, with the notes, reminders and attachments on it.",
  input: z.object({ businessId: z.string() }),
  output: Done,
  async run(ctx, { businessId }) {
    const b = await mustGet(ctx, "homeBusiness", businessId, "business");
    await deleteHangingOff(ctx, businessId);
    await deleteRow(ctx, "homeBusiness", businessId);
    return { deleted: { id: businessId, name: b.name ?? null } };
  },
});

/** A camera event, its snapshot and the snapshot's small copy. */
export async function removeCameraEvent(ctx: OpContext, e: Row): Promise<void> {
  await deleteRow(ctx, "homeCameraEvent", e.id);
  await deleteFile(ctx, e.snapshotKey);
  if (e.snapshotKey) await deleteFile(ctx, cameraThumbKey(e.snapshotKey));
}

/**
 * A camera visitor: their faces in the visitors collection, their kept
 * photo, and the row; their events stay, no longer pointing at them.
 */
export async function removeCameraVisitor(ctx: OpContext, v: Row): Promise<void> {
  const faceIds = ((v.faceIds ?? []) as (string | null)[]).filter((f): f is string => !!f);
  if (faceIds.length) {
    if (!ctx.cameras) throw new OpError("Forgetting a visitor's face isn't available here");
    await ctx.cameras.deleteVisitorFaces(faceIds);
  }
  for (const e of await rows(ctx, "homeCameraEvent", { visitorId: { eq: v.id } })) {
    await ctx.client.models.homeCameraEvent.update({ id: e.id, visitorId: null });
  }
  await deleteFile(ctx, v.photoKey);
  await deleteRow(ctx, "homeCameraVisitor", v.id);
}

export const deleteCameraEvent = defineOp({
  name: "delete_camera_event",
  domain: "cameras",
  access: "write",
  description: "Delete a doorbell / camera event by its ID, with its snapshot.",
  input: z.object({ eventId: z.string() }),
  output: Done,
  async run(ctx, { eventId }) {
    const e = await mustGet(ctx, "homeCameraEvent", eventId, "camera event");
    await removeCameraEvent(ctx, e);
    return { deleted: { id: eventId, name: e.summary ?? null } };
  },
});

export const deleteCameraVisitor = defineOp({
  name: "delete_camera_visitor",
  domain: "cameras",
  access: "write",
  description:
    "Forget a camera visitor (a face the doorbell keeps seeing): deletes their face data and photo. Their past events stay, as an unknown person. If they come back they start over as someone new.",
  input: z.object({ visitorId: z.string() }),
  output: Done,
  async run(ctx, { visitorId }) {
    const v = await mustGet(ctx, "homeCameraVisitor", visitorId, "camera visitor");
    await removeCameraVisitor(ctx, v);
    return { deleted: { id: visitorId, name: v.name ?? null } };
  },
});

export const deleteWardrobeItems = defineOp({
  name: "delete_wardrobe_items",
  domain: "wardrobe",
  access: "write",
  description:
    "Delete several wardrobe pieces at once, each like delete_wardrobe_item (photos deleted; looks and trip plans keep their other pieces). Ids that are already gone are listed in missing.",
  input: z.object({ itemIds: z.array(z.string()).min(1).max(200) }),
  output: z.object({ deleted: z.number(), looksChanged: z.number(), photosDeleted: z.number(), missing: z.array(z.string()) }),
  async run(ctx, { itemIds }) {
    let deleted = 0;
    let looksChanged = 0;
    let photosDeleted = 0;
    const missing: string[] = [];
    for (const itemId of new Set(itemIds)) {
      const { data } = await ctx.client.models.homeWardrobeItem.get({ id: itemId });
      if (!data) {
        missing.push(itemId);
        continue;
      }
      const r = await deleteWardrobeItem.run(ctx, { itemId });
      deleted++;
      looksChanged += r.looksChanged;
      photosDeleted += r.photosDeleted;
    }
    return { deleted, looksChanged, photosDeleted, missing };
  },
});

export const deleteOps = [
  deleteNote,
  deleteCameraEvent,
  deleteCameraVisitor,
  deleteBusiness,
  deletePetMedication,
  deletePetVaccine,
  deleteConversation,
  deleteFinanceTransaction,
  deleteFinanceSpendGroup,
  deleteWardrobeItem,
  deleteWardrobeItems,
  deleteWardrobeLook,
  deleteAttachment,
  deleteTrip,
  deleteDocument,
  deleteDocumentFile,
  deleteTask,
  deleteEvent,
  deleteChecklistOp,
  deleteShoppingList,
  deleteContact,
  deleteAlbum,
  deletePhotos,
  deleteInvoice,
  deletePaycheck,
] as const;
