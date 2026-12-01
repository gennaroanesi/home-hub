import { describe, expect, it } from "vitest";
describe("an everything-else spending line", () => {
  it("lists the spending no other line covers", async () => {
    const { uncoveredTransactions, isCatchAllLine } = await import("./budget");
    const w = { fromIso: "2026-11-01", toIso: "2026-11-30", label: "Nov" };
    const t = (id: string, category: string, amount = -10) => ({ id, accountId: "a", amount, category, date: "2026-11-05", status: "POSTED" }) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(uncoveredTransactions([t("a", "Dining"), t("b", "Flying: Clubs"), t("c", "Apparel")], w, ["Flying"]).map((x) => x.id).sort()).toEqual(["a", "c"]);
    expect(isCatchAllLine({ id: "x", seriesId: "x", name: "Mine", amount: 1, categories: [] } as any)).toBe(true); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(isCatchAllLine({ id: "x", seriesId: "x", name: "Pay", amount: 1, kind: "INCOME", categories: [] } as any)).toBe(false); // eslint-disable-line @typescript-eslint/no-explicit-any
  });
});
