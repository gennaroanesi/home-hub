/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from "vitest";
import { categoryPage, mergeItems, personItems } from "./wardrobe-data";

describe("wardrobe-data", () => {
  it("asks for one category's first page through the owner + category index", async () => {
    const graphql = vi.fn(async () => ({ data: { listHomeWardrobeItemByOwnerPersonIdAndCategory: { items: [{ id: "a" }, null], nextToken: "n1" } } }));
    const page = await categoryPage({ graphql }, "p1", "Tops");
    expect(page).toEqual({ items: [{ id: "a" }], nextToken: "n1" });
    expect((graphql.mock.calls[0] as any)[0].variables).toEqual({ ownerPersonId: "p1", category: { eq: "Tops" }, limit: 20, nextToken: null });
  });

  it("walks every page of a closet, and reports GraphQL errors", async () => {
    const pages = [
      { items: [{ id: "a" }], nextToken: "x" },
      { items: [{ id: "b" }], nextToken: null },
    ];
    const graphql = vi.fn(async () => ({ data: { listHomeWardrobeItemByOwnerPersonId: pages.shift() } }));
    expect(await personItems({ graphql }, "p1")).toEqual([{ id: "a" }, { id: "b" }]);
    const failing = { graphql: async () => Promise.reject({ errors: [{ message: "Validation error" }] }) };
    await expect(categoryPage(failing, "p1", "Tops")).rejects.toThrow("Validation error");
  });

  it("merges by id, newer rows winning", () => {
    expect(mergeItems([{ id: "a", n: 1 }, { id: "b", n: 1 }], [{ id: "b", n: 2 }, { id: "c", n: 1 }])).toEqual([
      { id: "a", n: 1 },
      { id: "b", n: 2 },
      { id: "c", n: 1 },
    ]);
  });
});
