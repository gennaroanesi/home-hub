// Adding to a shopping list, for every surface (web shopping page and week
// planner, phone, Janet, the API, inventory restock). One rule set:
// - the list is picked by id, or by name (fuzzy; none = the supermarket list);
// - an item already open on the list (same name) isn't added twice;
// - a new item goes at the end of the list, marked with who added it.

import { z } from "zod/v4";
import { listAllPages } from "../list-all";
import type { OpContext } from "./context";
import { OpError, defineOp } from "./define";

/* eslint-disable @typescript-eslint/no-explicit-any */

export async function shoppingLists(ctx: OpContext): Promise<any[]> {
  return (await listAllPages<any>(ctx.client.models.homeShoppingList)).filter((l) => !l.isArchived);
}

/** A list by name (exact, then contains either way); no name = the supermarket / grocery list, else the first. */
export function matchShoppingList(lists: any[], name?: string | null): any | null {
  if (lists.length === 0) return null;
  if (!name) {
    return (
      lists.find((l) => /supermarket|grocer/i.test(l.name)) ?? [...lists].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))[0]
    );
  }
  const q = name.toLowerCase().trim();
  return lists.find((l) => l.name.toLowerCase() === q) ?? lists.find((l) => l.name.toLowerCase().includes(q)) ?? lists.find((l) => q.includes(l.name.toLowerCase())) ?? null;
}

const ADDED_BY: Record<string, string> = { web: "ui", mobile: "mobile", whatsapp: "agent", api: "api", cli: "cli" };

/** Adds `name` to `list` unless it's already open there. */
export async function addToShoppingList(
  ctx: OpContext,
  list: { id: string; name: string },
  item: { name: string; quantity?: string | null; notes?: string | null; addedBy?: string },
): Promise<{ item: any; alreadyOnList: boolean }> {
  const name = item.name.trim();
  if (!name) throw new OpError("An item needs a name");
  const onList = await listAllPages<any>(ctx.client.models.homeShoppingItem, { filter: { listId: { eq: list.id } } });
  const open = onList.find((i) => !i.isChecked && i.name.trim().toLowerCase() === name.toLowerCase());
  if (open) return { item: open, alreadyOnList: true };
  const r = await ctx.client.models.homeShoppingItem.create({
    listId: list.id,
    name,
    quantity: item.quantity?.trim() || null,
    notes: item.notes?.trim() || null,
    isChecked: false,
    addedBy: item.addedBy ?? ctx.actor.personName ?? ADDED_BY[ctx.actor.via] ?? ctx.actor.via,
    sortOrder: onList.reduce((m, i) => Math.max(m, (i.sortOrder ?? 0) + 1), 0),
  });
  if (r.errors?.length || !r.data) throw new Error(r.errors?.[0]?.message ?? "Couldn't add it");
  return { item: r.data, alreadyOnList: false };
}

export const addShoppingItem = defineOp({
  name: "add_shopping_item",
  domain: "shopping",
  access: "write",
  description:
    "Add an item to a shopping list, matched by list name (fuzzy, case-insensitive). If no list name is given, uses the Supermarket list. " +
    "An item already on the list (not yet bought) isn't added again.",
  input: z.object({
    listId: z.string().optional().describe("Apps: the list by id"),
    listName: z.string().optional().describe("Name of the list, e.g. 'Supermarket' or 'Home Depot'. Fuzzy matched."),
    name: z.string().min(1).describe("Item name, e.g. 'olive oil'"),
    quantity: z.string().optional().describe("e.g. '2', '1 lb', '500g'"),
    notes: z.string().optional(),
  }),
  output: z.object({ itemId: z.string(), name: z.string(), listId: z.string(), listName: z.string(), alreadyOnList: z.boolean() }),
  async run(ctx, input) {
    const lists = await shoppingLists(ctx);
    const list = input.listId ? lists.find((l) => l.id === input.listId) : matchShoppingList(lists, input.listName);
    if (!list) {
      throw new OpError(
        input.listId
          ? `No shopping list ${input.listId}`
          : input.listName
            ? `No shopping list matching "${input.listName}". Use create_shopping_list first.`
            : "No shopping lists exist. Use create_shopping_list first.",
      );
    }
    const { item, alreadyOnList } = await addToShoppingList(ctx, list, input);
    return { itemId: item.id, name: item.name, listId: list.id, listName: list.name, alreadyOnList };
  },
});

async function allLists(ctx: OpContext): Promise<any[]> {
  return listAllPages<any>(ctx.client.models.homeShoppingList);
}

/** A list by id, or by name among active (or, when archived, archived-first) lists. */
async function pickList(ctx: OpContext, input: { listId?: string; listName?: string }, archived: boolean): Promise<any> {
  const lists = await allLists(ctx);
  if (input.listId) {
    const l = lists.find((x) => x.id === input.listId);
    if (!l) throw new OpError(`No shopping list ${input.listId}`);
    return l;
  }
  if (!input.listName) throw new OpError("Name the list (listName) or pass listId");
  const pool = lists.filter((l) => !!l.isArchived === archived);
  const l = matchShoppingList(pool, input.listName) ?? (archived ? matchShoppingList(lists, input.listName) : null);
  if (!l) throw new OpError(`No ${archived ? "" : "active "}list matching "${input.listName}"`);
  return l;
}

function must<T>(r: { data?: T | null; errors?: { message: string }[] | null }, what: string): T {
  if (r.errors?.length || !r.data) throw new Error(r.errors?.[0]?.message ?? `Couldn't ${what}`);
  return r.data;
}

const listRef = {
  listId: z.string().optional().describe("Apps: the list by id"),
  listName: z.string().optional().describe("The list's name (fuzzy matched)"),
};
const listOut = z.object({ success: z.boolean(), listId: z.string(), name: z.string() });
const itemOut = z.object({ success: z.boolean(), itemId: z.string(), name: z.string().optional() });

export const createShoppingList = defineOp({
  name: "create_shopping_list",
  domain: "shopping",
  access: "write",
  description: "Create a new shopping list. Only use when the user explicitly wants a new list that doesn't exist.",
  input: z.object({
    name: z.string().min(1),
    emoji: z.string().optional().describe("Single emoji character for the list"),
  }),
  output: listOut,
  async run(ctx, input) {
    const name = input.name.trim();
    if (!name) throw new OpError("A list needs a name");
    const lists = await allLists(ctx);
    const l = must<any>(
      await ctx.client.models.homeShoppingList.create({
        name,
        emoji: input.emoji?.trim() || null,
        sortOrder: lists.reduce((m, x) => Math.max(m, (x.sortOrder ?? 0) + 1), 0),
      }),
      "create the list",
    );
    return { success: true, listId: l.id, name: l.name };
  },
});

export const updateShoppingList = defineOp({
  name: "update_shopping_list",
  domain: "shopping",
  access: "write",
  description: "Update fields on an existing shopping list by its ID. For archive/unarchive use archive_shopping_list / unarchive_shopping_list.",
  input: z.object({
    listId: z.string(),
    name: z.string().optional(),
    emoji: z.string().optional().describe("Empty string clears it"),
    sortOrder: z.number().int().optional(),
  }),
  output: listOut,
  async run(ctx, input) {
    const patch: Record<string, unknown> = { id: input.listId };
    if (input.name !== undefined) {
      if (!input.name.trim()) throw new OpError("A list needs a name");
      patch.name = input.name.trim();
    }
    if (input.emoji !== undefined) patch.emoji = input.emoji.trim() || null;
    if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;
    const l = must<any>(await ctx.client.models.homeShoppingList.update(patch as any), "update the list");
    return { success: true, listId: l.id, name: l.name };
  },
});

export const archiveShoppingList = defineOp({
  name: "archive_shopping_list",
  domain: "shopping",
  access: "write",
  description: "Archive a shopping list (by name, fuzzy matched). Archived lists are hidden from the main view but kept as a record.",
  input: z.object(listRef),
  output: listOut,
  async run(ctx, input) {
    const list = await pickList(ctx, input, false);
    must(await ctx.client.models.homeShoppingList.update({ id: list.id, isArchived: true, archivedAt: new Date().toISOString() }), "archive it");
    return { success: true, listId: list.id, name: list.name };
  },
});

export const unarchiveShoppingList = defineOp({
  name: "unarchive_shopping_list",
  domain: "shopping",
  access: "write",
  description: "Unarchive a previously archived shopping list.",
  input: z.object(listRef),
  output: listOut,
  async run(ctx, input) {
    const list = await pickList(ctx, input, true);
    must(await ctx.client.models.homeShoppingList.update({ id: list.id, isArchived: false, archivedAt: null }), "unarchive it");
    return { success: true, listId: list.id, name: list.name };
  },
});

async function setChecked(ctx: OpContext, itemId: string, checked: boolean) {
  const it = must<any>(
    await ctx.client.models.homeShoppingItem.update({ id: itemId, isChecked: checked, checkedAt: checked ? new Date().toISOString() : null }),
    checked ? "check it off" : "uncheck it",
  );
  return { success: true, itemId: it.id, name: it.name };
}

export const checkShoppingItem = defineOp({
  name: "check_shopping_item",
  domain: "shopping",
  access: "write",
  description: "Mark a shopping item as bought/checked by its ID.",
  input: z.object({ itemId: z.string() }),
  output: itemOut,
  run: (ctx, input) => setChecked(ctx, input.itemId, true),
});

export const uncheckShoppingItem = defineOp({
  name: "uncheck_shopping_item",
  domain: "shopping",
  access: "write",
  description:
    "Un-check a shopping item by its ID (sets isChecked=false and clears checkedAt). Mirror of check_shopping_item — use when the user says they did NOT actually buy something or want to restore it to the active list.",
  input: z.object({ itemId: z.string() }),
  output: itemOut,
  run: (ctx, input) => setChecked(ctx, input.itemId, false),
});

export const updateShoppingItem = defineOp({
  name: "update_shopping_item",
  domain: "shopping",
  access: "write",
  description: "Update fields on an existing shopping item by its ID. For checking items off use check_shopping_item; to uncheck use uncheck_shopping_item.",
  input: z.object({
    itemId: z.string(),
    name: z.string().optional(),
    quantity: z.string().optional().describe("Pass empty string to clear."),
    notes: z.string().optional().describe("Pass empty string to clear."),
    sortOrder: z.number().int().optional(),
  }),
  output: itemOut,
  async run(ctx, input) {
    const patch: Record<string, unknown> = { id: input.itemId };
    if (input.name !== undefined) {
      if (!input.name.trim()) throw new OpError("An item needs a name");
      patch.name = input.name.trim();
    }
    if (input.quantity !== undefined) patch.quantity = input.quantity.trim() || null;
    if (input.notes !== undefined) patch.notes = input.notes.trim() || null;
    if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;
    const it = must<any>(await ctx.client.models.homeShoppingItem.update(patch as any), "update the item");
    return { success: true, itemId: it.id, name: it.name };
  },
});

export const deleteShoppingItem = defineOp({
  name: "delete_shopping_item",
  domain: "shopping",
  access: "write",
  description:
    "Hard-delete a shopping item by its ID (or several with itemIds, e.g. clearing the checked ones). Use when the user wants to fully remove an item (typo, added to the wrong list) rather than mark it as bought.",
  input: z.object({
    itemId: z.string().optional(),
    itemIds: z.array(z.string()).optional().describe("Several items at once"),
  }),
  output: z.object({ success: z.boolean(), itemId: z.string().optional(), deleted: z.number() }),
  async run(ctx, input) {
    const ids = [...(input.itemId ? [input.itemId] : []), ...(input.itemIds ?? [])];
    if (ids.length === 0) throw new OpError("Pass itemId or itemIds");
    let deleted = 0;
    for (const id of ids) {
      const r = await ctx.client.models.homeShoppingItem.delete({ id });
      if (r.errors?.length) throw new Error(r.errors[0].message);
      deleted++;
    }
    return { success: true, itemId: input.itemId, deleted };
  },
});

// ── Reads ───────────────────────────────────────────────────────────────────

const ItemRow = z.object({
  id: z.string(),
  listId: z.string(),
  list: z.string(),
  name: z.string(),
  quantity: z.string().nullable(),
  notes: z.string().nullable(),
  addedBy: z.string().nullable(),
});

const itemRow = (i: any, list: any): z.infer<typeof ItemRow> => ({
  id: i.id,
  listId: i.listId,
  list: list?.name ?? "?",
  name: i.name,
  quantity: i.quantity != null && i.quantity !== "" ? String(i.quantity) : null,
  notes: i.notes ?? null,
  addedBy: i.addedBy ?? null,
});

async function openItems(ctx: OpContext, listId?: string): Promise<any[]> {
  const rows = await listAllPages<any>(ctx.client.models.homeShoppingItem, {
    filter: { isChecked: { eq: false }, ...(listId ? { listId: { eq: listId } } : {}) },
  });
  return rows.filter((i) => !i.isChecked).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

export const listShoppingLists = defineOp({
  name: "list_shopping_lists",
  domain: "shopping",
  access: "read",
  description: "List the shopping lists (e.g. Supermarket, Home Depot) with how many items are still to buy on each. includeArchived=true adds the archived ones.",
  input: z.object({ includeArchived: z.boolean().optional() }),
  output: z.object({
    lists: z.array(z.object({ id: z.string(), name: z.string(), emoji: z.string().nullable(), isArchived: z.boolean(), uncheckedCount: z.number() })),
  }),
  async run(ctx, input) {
    const [lists, items] = await Promise.all([allLists(ctx), openItems(ctx)]);
    return {
      lists: lists
        .filter((l) => input.includeArchived || !l.isArchived)
        .sort((a, b) => Number(!!a.isArchived) - Number(!!b.isArchived) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        .map((l) => ({
          id: l.id,
          name: l.name,
          emoji: l.emoji ?? null,
          isArchived: !!l.isArchived,
          uncheckedCount: items.filter((i) => i.listId === l.id).length,
        })),
    };
  },
});

export const listShoppingItems = defineOp({
  name: "list_shopping_items",
  domain: "shopping",
  access: "read",
  description: "List the items still to buy on a shopping list (by name or id), or on every active list when none is named, in the list's order.",
  input: z.object({ listName: z.string().optional(), listId: z.string().optional() }),
  output: z.object({ listName: z.string().nullable(), items: z.array(ItemRow) }),
  async run(ctx, input) {
    if (input.listName || input.listId) {
      const list = await pickList(ctx, input, false);
      return { listName: list.name, items: (await openItems(ctx, list.id)).map((i) => itemRow(i, list)) };
    }
    const [lists, items] = await Promise.all([allLists(ctx), openItems(ctx)]);
    const active = new Map(lists.filter((l) => !l.isArchived).map((l) => [l.id, l]));
    const order = new Map([...active.values()].map((l) => [l.id, l.sortOrder ?? 0]));
    return {
      listName: null,
      items: items
        .filter((i) => active.has(i.listId))
        .sort((a, b) => (order.get(a.listId) ?? 0) - (order.get(b.listId) ?? 0) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        .map((i) => itemRow(i, active.get(i.listId))),
    };
  },
});

export const shoppingOps = [
  listShoppingLists,
  listShoppingItems,
  addShoppingItem,
  createShoppingList,
  updateShoppingList,
  archiveShoppingList,
  unarchiveShoppingList,
  checkShoppingItem,
  uncheckShoppingItem,
  updateShoppingItem,
  deleteShoppingItem,
] as const;
