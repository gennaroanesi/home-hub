// Checklists and their items, for every surface: the web checklist panel and
// Checklists page, the phone's, Janet and the API. One rule set:
// - a new list goes after the other lists of what it belongs to;
// - a new item goes last in its section (or the list), so batches keep their order;
// - copies (duplicate, save as template, from template) are copyChecklist
//   (lib/checklist.ts), every item in order, unchecked;
// - ticking sets doneAt; archiving keeps archivedAt (archivePatch);
// - deleting a list is delete_checklist (lib/ops/deletes.ts).
// The tool names are Janet's old ones, kept for API clients.

import { z } from "zod/v4";
import { TEMPLATE_ENTITY_ID, archivePatch, copyChecklist, moveToSectionPatch, nextItemSortOrder } from "../checklist";
import { listAllPages } from "../list-all";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";
import { deleteChecklistOp } from "./deletes";
import { loadPeople, resolvePeopleNames } from "./tasks";

/* eslint-disable @typescript-eslint/no-explicit-any */

const ENTITY_TYPES = ["TRIP", "EVENT", "DOCUMENT", "TASK", "PREGNANCY", "TEMPLATE", "OTHER"] as const;

/** A pregnancy checklist with no entityId: the named person's active pregnancy, or the only active one. */
async function activePregnancyId(ctx: OpContext, personName?: string): Promise<string> {
  const active = (await listAllPages<any>(ctx.client.models.homePregnancy)).filter((p) => p.status === "ACTIVE");
  if (personName) {
    const [pid] = resolvePeopleNames([personName], await loadPeople(ctx));
    const match = active.find((p) => p.personId === pid);
    if (!match) throw new OpError(`No active pregnancy for ${personName}`);
    return match.id;
  }
  if (active.length === 1) return active[0].id;
  throw new OpError(active.length ? "Multiple active pregnancies — pass personName" : "No active pregnancy — create one with set_pregnancy");
}

async function mustList(ctx: OpContext, id: string | undefined, what = "checklistId"): Promise<any> {
  if (!id) throw new OpError(`${what} is required`);
  const { data } = await ctx.client.models.homeChecklist.get({ id });
  if (!data) throw new OpError(`No checklist ${id}`);
  return data;
}

async function nextListOrder(ctx: OpContext, entityId: string): Promise<number> {
  const lists = await listAllPages<any>(ctx.client.models.homeChecklist, { filter: { entityId: { eq: entityId } } });
  return lists.reduce((m, l) => Math.max(m, (l.sortOrder ?? 0) + 1), 0);
}

async function itemsOf(ctx: OpContext, checklistId: string): Promise<any[]> {
  return listAllPages<any>(ctx.client.models.homeChecklistItem, { filter: { checklistId: { eq: checklistId } } });
}

const ok = (r: { errors?: { message: string }[] | null; data?: any }) => {
  if (r.errors?.length) throw new Error(r.errors[0].message);
  return r.data;
};

export const manageChecklist = defineOp({
  name: "manage_checklist",
  domain: "checklists",
  access: "write",
  description:
    "Create, rename, delete, duplicate, save-as-template, copy from a template, archive / unarchive, move or set auto-add on a checklist. Checklists attach to entities " +
    "(trip, event, document, task, pregnancy). For a pregnancy checklist (hospital bag, nursery prep) pass entityType=PREGNANCY and omit entityId — the active " +
    "pregnancy is used (personName if there are several). 'duplicate' copies all items (unchecked) to the same or a different entity. 'save_as_template' saves a " +
    "copy as a reusable template; 'from_template' makes a checklist from one. 'move' re-attaches it to another entity. 'set_auto_attach' (templates) copies it onto every trip.",
  input: z.object({
    action: z.enum(["create", "rename", "delete", "duplicate", "save_as_template", "from_template", "archive", "unarchive", "move", "set_auto_attach"]),
    entityType: z.enum(ENTITY_TYPES).optional().describe("create / duplicate / from_template / move: what it belongs to"),
    entityId: z.string().optional(),
    personName: z.string().optional().describe("entityType PREGNANCY without entityId: whose pregnancy"),
    checklistId: z.string().optional().describe("The checklist (the source, for duplicate / save_as_template)"),
    templateId: z.string().optional().describe("from_template: the template to copy"),
    name: z.string().optional().describe("create / rename; optional new name for a copy"),
    autoAttachTrips: z.boolean().optional().describe("set_auto_attach: on or off"),
  }),
  output: z.object({ checklistId: z.string(), name: z.string(), itemsCopied: z.number().optional(), success: z.boolean() }),
  async run(ctx, input) {
    const M = ctx.client.models;
    const { action } = input;
    let entityId = input.entityId;
    if (input.entityType === "PREGNANCY" && !entityId && ["create", "duplicate", "from_template", "move"].includes(action)) {
      entityId = await activePregnancyId(ctx, input.personName);
    }
    if (input.entityType === "TEMPLATE" && !entityId) entityId = TEMPLATE_ENTITY_ID;

    if (action === "create") {
      const name = input.name?.trim();
      if (!input.entityType || !entityId || !name) throw new OpError("entityType, entityId and name are required for create");
      const row = ok(await M.homeChecklist.create({ entityType: input.entityType, entityId, name, sortOrder: await nextListOrder(ctx, entityId) }));
      return { success: true, checklistId: row.id, name };
    }
    if (action === "from_template") {
      const tmpl = await mustList(ctx, input.templateId, "templateId");
      if (!input.entityType || !entityId) throw new OpError("entityType and entityId are required for from_template");
      const copy = await copyChecklist(ctx.client, tmpl, { entityType: input.entityType, entityId, sortOrder: await nextListOrder(ctx, entityId), ...(input.name?.trim() ? { name: input.name.trim() } : {}) });
      return { success: true, checklistId: copy.id, name: copy.name, itemsCopied: copy.itemsCopied };
    }

    const cl = await mustList(ctx, input.checklistId);
    switch (action) {
      case "rename": {
        const name = input.name?.trim();
        if (!name) throw new OpError("name is required for rename");
        ok(await M.homeChecklist.update({ id: cl.id, name }));
        return { success: true, checklistId: cl.id, name };
      }
      case "delete": {
        await deleteChecklistOp.run(ctx, { checklistId: cl.id });
        return { success: true, checklistId: cl.id, name: cl.name };
      }
      case "duplicate":
      case "save_as_template": {
        const target =
          action === "save_as_template"
            ? { entityType: "TEMPLATE" as const, entityId: TEMPLATE_ENTITY_ID }
            : { entityType: input.entityType ?? cl.entityType, entityId: entityId ?? cl.entityId };
        const copy = await copyChecklist(ctx.client, cl, { ...target, sortOrder: await nextListOrder(ctx, target.entityId), ...(input.name?.trim() ? { name: input.name.trim() } : {}) });
        return { success: true, checklistId: copy.id, name: copy.name, itemsCopied: copy.itemsCopied };
      }
      case "archive":
      case "unarchive":
        ok(await M.homeChecklist.update({ id: cl.id, ...archivePatch(action === "archive") }));
        return { success: true, checklistId: cl.id, name: cl.name };
      case "move": {
        if (!input.entityType || !entityId) throw new OpError("entityType and entityId are required for move");
        ok(await M.homeChecklist.update({ id: cl.id, entityType: input.entityType, entityId, sortOrder: await nextListOrder(ctx, entityId) }));
        return { success: true, checklistId: cl.id, name: cl.name };
      }
      case "set_auto_attach": {
        if (cl.entityType !== "TEMPLATE") throw new OpError("Only a template can be added to every trip");
        ok(await M.homeChecklist.update({ id: cl.id, autoAttachTrips: input.autoAttachTrips ?? true }));
        return { success: true, checklistId: cl.id, name: cl.name };
      }
    }
    throw new OpError(`Unknown action ${action}`);
  },
});

const ItemRef = z.object({
  itemId: z.string().optional(),
  text: z.string().optional(),
  section: z.string().nullable().optional(),
  done: z.boolean().optional(),
});

export const manageChecklistItems = defineOp({
  name: "manage_checklist_items",
  domain: "checklists",
  access: "write",
  description:
    "Add, toggle (or set done), rename, move to a section, or remove items of a checklist. Supports BATCH: pass 'items' to add / toggle / remove several in one call " +
    "(much faster than one call per item). New items go last in their section, in the order given. Items can belong to a section ('Clothes'); null = General.",
  input: z.object({
    action: z.enum(["add", "toggle", "rename", "remove", "move"]),
    checklistId: z.string(),
    itemId: z.string().optional().describe("toggle / rename / move / remove of one item"),
    text: z.string().optional().describe("add / rename of one item"),
    section: z.string().nullable().optional().describe("add: its section; move: the section to move to (null = General)"),
    done: z.boolean().optional().describe("toggle: set done (true) or not done (false) instead of flipping"),
    items: z.array(ItemRef).optional().describe("Batch: add [{text, section?}], toggle / remove [{itemId, done?}]"),
  }),
  output: z.object({
    success: z.boolean(),
    added: z.number().optional(),
    changed: z.array(z.object({ itemId: z.string(), text: z.string().optional(), isDone: z.boolean().optional(), section: z.string().nullable().optional() })),
    removed: z.number().optional(),
  }),
  async run(ctx, input) {
    const M = ctx.client.models;
    await mustList(ctx, input.checklistId);
    const existing = await itemsOf(ctx, input.checklistId);
    const byId = new Map(existing.map((i) => [i.id, i]));
    const batch = input.items?.length ? input.items : [{ itemId: input.itemId, text: input.text, section: input.section, done: input.done }];
    const mine = (id?: string) => {
      const it = id ? byId.get(id) : undefined;
      if (!it) throw new OpError(id ? `No item ${id} on this checklist` : "itemId is required");
      return it;
    };

    switch (input.action) {
      case "add": {
        const changed = [];
        for (const b of batch) {
          const text = b.text?.trim();
          if (!text) continue;
          const section = b.section?.trim() || null;
          const row = ok(
            await M.homeChecklistItem.create({ checklistId: input.checklistId, text, section, isDone: false, sortOrder: nextItemSortOrder(existing, section) }),
          );
          existing.push(row);
          changed.push({ itemId: row.id, text, section });
        }
        if (!changed.length) throw new OpError("text or items with text are required for add");
        return { success: true, added: changed.length, changed };
      }
      case "toggle": {
        const changed = [];
        for (const b of batch) {
          const it = mine(b.itemId);
          const isDone = b.done ?? input.done ?? !it.isDone;
          ok(await M.homeChecklistItem.update({ id: it.id, isDone, doneAt: isDone ? (it.isDone && it.doneAt ? it.doneAt : new Date().toISOString()) : null }));
          changed.push({ itemId: it.id, text: it.text, isDone });
        }
        return { success: true, changed };
      }
      case "rename": {
        const it = mine(input.itemId);
        const text = input.text?.trim();
        if (!text) throw new OpError("text is required for rename (remove deletes an item)");
        ok(await M.homeChecklistItem.update({ id: it.id, text }));
        return { success: true, changed: [{ itemId: it.id, text }] };
      }
      case "move": {
        const it = mine(input.itemId);
        const section = input.section?.trim() || null;
        const patch = moveToSectionPatch(existing, it.id, section);
        if (patch) ok(await M.homeChecklistItem.update({ id: it.id, ...patch }));
        return { success: true, changed: [{ itemId: it.id, section }] };
      }
      case "remove": {
        let removed = 0;
        for (const b of batch) {
          const it = mine(b.itemId);
          ok(await M.homeChecklistItem.delete({ id: it.id }));
          removed++;
        }
        return { success: true, removed, changed: [] };
      }
    }
  },
});

export const checklistOps = [manageChecklist, manageChecklistItems] as const;
