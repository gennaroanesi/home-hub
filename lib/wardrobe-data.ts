// Loading one person's closet in pieces for the wardrobe page: each
// category's first page through the ownerPersonId + category index, more of
// a category on demand, or the whole closet / all their looks through the
// ownerPersonId index. Raw GraphQL, like lib/finance/data.ts (the model
// client can't run secondary-index queries for our lowercase model names).

/* eslint-disable @typescript-eslint/no-explicit-any */
import { inCategory } from "./wardrobe";
type Client = any;

const ITEM_FIELDS = `id ownerPersonId category name brand color colorHex size fabric fit styleCode status season formality notes url price quantity
  imageKeys lastWornOn externalId createdAt updatedAt`;
const LOOK_FIELDS = `id ownerPersonId title palette occasion note previewImageKey tryOnJobId stylingInstructions generationBrief itemIds source sortOrder
  externalId createdAt updatedAt`;

export type Page<T> = { items: T[]; nextToken: string | null };

/** How many pieces of a category the page shows before "Load more". */
export const CATEGORY_PAGE = 20;

async function run(client: Client, field: string, query: string, variables: Record<string, unknown>): Promise<Page<any>> {
  try {
    const res = await client.graphql({ query, variables });
    if (res?.errors?.length) throw new Error(res.errors[0].message);
    const conn = res?.data?.[field];
    return { items: (conn?.items ?? []).filter(Boolean), nextToken: conn?.nextToken ?? null };
  } catch (e: any) {
    // client.graphql throws { data, errors } on GraphQL errors.
    throw new Error(e?.errors?.[0]?.message ?? (e instanceof Error ? e.message : String(e)));
  }
}

/**
 * One page of a person's pieces in one top-level category, its
 * sub-categories included ("Tops" brings "Tops: Polos" too: the sort key
 * begins with it). Another category that merely starts the same way
 * ("Topsoil") is dropped from the page.
 */
export async function categoryPage<T = any>(client: Client, ownerPersonId: string, category: string, nextToken: string | null = null, limit = CATEGORY_PAGE): Promise<Page<T>> {
  const field = "listHomeWardrobeItemByOwnerPersonIdAndCategory";
  const page = await run(
    client,
    field,
    `query Q($ownerPersonId: ID!, $category: ModelStringKeyConditionInput, $limit: Int, $nextToken: String) {
      ${field}(ownerPersonId: $ownerPersonId, category: $category, limit: $limit, nextToken: $nextToken) { items { ${ITEM_FIELDS} } nextToken }
    }`,
    { ownerPersonId, category: { beginsWith: category }, limit, nextToken },
  );
  return { ...page, items: page.items.filter((i: any) => inCategory(i.category, category)) };
}

async function allPages<T>(page: (next: string | null) => Promise<Page<T>>): Promise<T[]> {
  const out: T[] = [];
  let next: string | null = null;
  do {
    const p = await page(next);
    out.push(...p.items);
    next = p.nextToken;
  } while (next);
  return out;
}

/** Every piece in a person's closet. */
export function personItems<T = any>(client: Client, ownerPersonId: string): Promise<T[]> {
  const field = "listHomeWardrobeItemByOwnerPersonId";
  return allPages((nextToken) =>
    run(
      client,
      field,
      `query Q($ownerPersonId: ID!, $limit: Int, $nextToken: String) { ${field}(ownerPersonId: $ownerPersonId, limit: $limit, nextToken: $nextToken) { items { ${ITEM_FIELDS} } nextToken } }`,
      { ownerPersonId, limit: 1000, nextToken },
    ),
  );
}

/** Every saved look of a person. */
export function personLooks<T = any>(client: Client, ownerPersonId: string): Promise<T[]> {
  const field = "listHomeWardrobeLookByOwnerPersonId";
  return allPages((nextToken) =>
    run(
      client,
      field,
      `query Q($ownerPersonId: ID!, $limit: Int, $nextToken: String) { ${field}(ownerPersonId: $ownerPersonId, limit: $limit, nextToken: $nextToken) { items { ${LOOK_FIELDS} } nextToken } }`,
      { ownerPersonId, limit: 1000, nextToken },
    ),
  );
}

/** Merge freshly loaded pieces into what's there (same id = replaced). */
export function mergeItems<T extends { id: string }>(have: T[], add: T[]): T[] {
  const byId = new Map(have.map((i) => [i.id, i]));
  for (const i of add) byId.set(i.id, i);
  return [...byId.values()];
}
