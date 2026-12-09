import { describe, expect, it } from "vitest";
import { EMPTY_BULK_DRAFT, bulkChanges, bulkChangesLabel } from "./wardrobe-bulk";

describe("bulk wardrobe edits", () => {
  it("sends only what was filled in", () => {
    expect(bulkChanges(EMPTY_BULK_DRAFT)).toEqual({});
    const c = bulkChanges({ ...EMPTY_BULK_DRAFT, status: "RETIRE", category: " Tops: Polos ", formality: "NONE", text: { brand: " Sunspel ", size: "  " } });
    expect(c).toEqual({ status: "RETIRE", category: "Tops: Polos", formality: null, brand: "Sunspel" });
    expect(bulkChangesLabel(c)).toBe("Category: Tops: Polos · Status: Retire · Formality: none · Brand: Sunspel");
  });
});
