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

export const shoppingOps = [addShoppingItem] as const;
