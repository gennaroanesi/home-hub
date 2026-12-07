import { describe, expect, it } from "vitest";
import {
  addDaysYmd,
  categoriesFor,
  closetCounts,
  dayBoundsUtc,
  filterCloset,
  filterLooks,
  itemIdsInLooks,
  lookOccasions,
  sameIdSet,
  matchesSearch,
  isDarkHex,
  isWearable,
  makeMain,
  quantityOf,
  recentlyWorn,
  slugify,
  splitNameQuantity,
  wardrobeItemForApi,
  DEFAULT_CATEGORIES,
  addCategory,
  applyCategoryRename,
  categoryLeaf,
  categoryTree,
  inCategory,
  moveSubCategory,
  moveTopCategory,
  planCategoryRename,
  removeCategory,
  renamedCategory,
  subCategoryParts,
  topCategory,
} from "./wardrobe";

describe("quantity", () => {
  it("splits an old (×N) suffix off the name", () => {
    expect(splitNameQuantity("Supima cotton crew tee (×4)")).toEqual({ name: "Supima cotton crew tee", quantity: 4 });
    expect(splitNameQuantity("Linen shirt (x2)")).toEqual({ name: "Linen shirt", quantity: 2 });
    expect(splitNameQuantity("Boot (675 last)")).toEqual({ name: "Boot (675 last)", quantity: null });
    expect(splitNameQuantity("Tee (×0)")).toEqual({ name: "Tee (×0)", quantity: null });
  });

  it("treats missing or bad counts as one", () => {
    expect(quantityOf({})).toBe(1);
    expect(quantityOf({ quantity: 0 })).toBe(1);
    expect(quantityOf({ quantity: 3 })).toBe(3);
    expect(wardrobeItemForApi({ id: "a", quantity: null }).quantity).toBe(1);
  });
});
import {
  buildSuggestPrompt,
  describeWeather,
  fetchDayWeather,
  parseSuggestions,
  type SuggestContext,
} from "./wardrobe-suggest";

describe("categoriesFor", () => {
  it("falls back to the defaults without a profile", () => {
    expect(categoriesFor(null, [])).toEqual(DEFAULT_CATEGORIES);
  });
  it("keeps profile order and appends categories only items use", () => {
    expect(categoriesFor(["Golf", "Tops"], [{ category: "tops" }, { category: "Hats" }])).toEqual(["Golf", "Tops", "Hats"]);
  });
});

describe("photos", () => {
  it("makeMain moves the chosen photo to the front", () => {
    expect(makeMain(["a", "b", "c"], 2)).toEqual(["c", "a", "b"]);
    expect(makeMain(["a", "b"], 0)).toEqual(["a", "b"]);
  });
});

describe("status + wear history", () => {
  it("only owned, non-retired items are wearable", () => {
    expect(isWearable({ status: "KEEP" })).toBe(true);
    expect(isWearable({ status: null })).toBe(true);
    expect(isWearable({ status: "TAILOR" })).toBe(true);
    expect(isWearable({ status: "RETIRE" })).toBe(false);
    expect(isWearable({ status: "WISHLIST" })).toBe(false);
  });
  it("recentlyWorn returns ids since a date, newest first, deduped", () => {
    const wears = [
      { date: "2026-10-20", itemIds: ["old"] },
      { date: "2026-10-25", itemIds: ["a", "b"] },
      { date: "2026-10-26", itemIds: ["b", "c"] },
    ];
    expect(recentlyWorn(wears, "2026-10-24")).toEqual(["b", "c", "a"]);
  });
});

describe("dates", () => {
  it("addDaysYmd crosses month ends", () => {
    expect(addDaysYmd("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDaysYmd("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("dayBoundsUtc uses the local day in the timezone (CDT and CST)", () => {
    expect(dayBoundsUtc("2026-10-26", "America/Chicago").start.toISOString()).toBe("2026-10-26T05:00:00.000Z");
    expect(dayBoundsUtc("2026-12-01", "America/Chicago").start.toISOString()).toBe("2026-12-01T06:00:00.000Z");
  });
});

describe("closet filters", () => {
  const items = [
    { id: "a", category: "Knitwear", name: "Cashmere crew", brand: "Drake's", color: "Navy", fabric: "merino wool", imageKeys: ["k"] },
    { id: "b", category: "Pants", name: "Flannel", status: "WISHLIST" },
    { id: "c", category: "Pants", name: "Chino", status: "RETIRE" },
  ];
  const inLooks = itemIdsInLooks([{ itemIds: ["a", null] }]);
  const f = { category: "", status: "" as const, inLook: "" as const, search: "" };
  it("matches every word anywhere", () => {
    expect(matchesSearch("navy wool", ["Cashmere", "Navy", "merino wool"])).toBe(true);
    expect(matchesSearch("navy linen", ["Navy"])).toBe(false);
  });
  it("filters by status, category, looks and search", () => {
    expect(filterCloset(items, { ...f, status: "OWNED" }, inLooks).map((i) => i.id)).toEqual(["a"]);
    expect(filterCloset(items, { ...f, status: "WISHLIST" }, inLooks).map((i) => i.id)).toEqual(["b"]);
    expect(filterCloset(items, { ...f, category: "Pants" }, inLooks).map((i) => i.id)).toEqual(["b", "c"]);
    expect(filterCloset(items, { ...f, inLook: "NO" }, inLooks).map((i) => i.id)).toEqual(["b", "c"]);
    expect(filterCloset(items, { ...f, search: "drake navy" }, inLooks).map((i) => i.id)).toEqual(["a"]);
  });
  it("counts", () => expect(closetCounts(items)).toEqual({ owned: 1, wish: 1, photos: 1 }));
  it("looks: occasions, filters, same piece sets", () => {
    const looks = [
      { title: "Desk", occasion: "Office", itemIds: ["a"] },
      { title: "Board", occasion: "office ", itemIds: ["b"], previewImageKey: "k" },
      { title: "Golf", occasion: "Golf", itemIds: [] },
    ];
    expect(lookOccasions(looks)).toEqual([
      ["office", { label: "Office", count: 2 }],
      ["golf", { label: "Golf", count: 1 }],
    ]);
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(filterLooks(looks, { occasion: "office", tryOn: false, search: "" }, byId).map((l) => l.title)).toEqual(["Desk", "Board"]);
    expect(filterLooks(looks, { occasion: "", tryOn: true, search: "" }, byId).map((l) => l.title)).toEqual(["Board"]);
    expect(filterLooks(looks, { occasion: "", tryOn: false, search: "cashmere" }, byId).map((l) => l.title)).toEqual(["Desk"]);
    expect(sameIdSet(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameIdSet(["a"], ["a", "b"])).toBe(false);
  });
});

describe("misc", () => {
  it("slugify", () => expect(slugify("Air Force 1 '07 LV8")).toBe("air-force-1-07-lv8"));
  it("isDarkHex", () => {
    expect(isDarkHex("#1f2a44")).toBe(true);
    expect(isDarkHex("#efe6d8")).toBe(false);
  });
});

const ctx: SuggestContext = {
  person: { id: "p1", name: "Gennaro" },
  styleNotes: "No black on top.",
  date: "2026-10-26",
  timezone: "America/Chicago",
  items: [
    { id: "top", category: "Knitwear", name: "Cashmere crew", color: "Navy", colorHex: "#1f2a44" },
    { id: "pant", category: "Pants", name: "Flannel", color: "Grey" },
    { id: "shoe", category: "Shoes", name: "Lodge boot", color: "Chestnut" },
  ],
  wishlist: [{ id: "wish", category: "Outerwear", name: "Barbour Ashby", status: "WISHLIST" }],
  recentlyWornIds: ["pant"],
  events: [{ title: "Board review", startAt: "2026-10-26T15:00:00Z" }],
  weather: { highF: 68, lowF: 51, precipChance: 40, summary: "Showers" },
};

describe("suggester prompt + parsing", () => {
  it("prompt carries the brief, weather, calendar, recent wears and ids", () => {
    const { system, user } = buildSuggestPrompt(ctx, { occasion: "office", request: null, count: 2 });
    expect(system).toContain("No black on top.");
    expect(user).toContain("high 68°F");
    expect(user).toContain("40% chance of rain");
    expect(user).toContain("Board review");
    expect(user).toContain("Recently worn (avoid): pant");
    expect(user).toContain("[top]");
    expect(user).toContain("Wishlist (not owned yet)");
    expect(user).toContain("Propose 2 outfits");
  });

  it("drops invented ids, duplicates and outfits that end up too small", () => {
    const raw = {
      outfits: [
        { title: "Navy over grey", itemIds: ["top", "pant", "wish", "shoe", "top", "ghost"], why: "x" },
        { title: "Too small", itemIds: ["top", "ghost"], why: "y" },
        { title: "Nothing owned", itemIds: ["wish", "ghost", "wish"], why: "z" },
        { title: "", itemIds: ["pant", "shoe"] },
      ],
    };
    const out = parseSuggestions(raw, ctx, 5);
    expect(out).toHaveLength(2);
    expect(out[0].itemIds).toEqual(["top", "pant", "wish", "shoe"]);
    expect(out[0].wishlistItemIds).toEqual(["wish"]);
    expect(out[1].title).toBe("Outfit");
    expect(out[1].wishlistItemIds).toEqual([]);
  });

  it("caps at the requested count and tolerates garbage", () => {
    expect(parseSuggestions(null, ctx, 3)).toEqual([]);
    const many = { outfits: Array.from({ length: 5 }, () => ({ title: "t", itemIds: ["top", "pant"] })) };
    expect(parseSuggestions(many, ctx, 2)).toHaveLength(2);
  });
});

describe("weather", () => {
  it("parses an Open-Meteo daily response", async () => {
    const fake = (async () =>
      new Response(
        JSON.stringify({
          daily: { temperature_2m_max: [71.6], temperature_2m_min: [52.2], precipitation_probability_max: [10], weather_code: [2] },
        }),
      )) as unknown as typeof fetch;
    const w = await fetchDayWeather("2026-10-26", "America/Chicago", undefined, fake);
    expect(w).toEqual({ highF: 72, lowF: 52, precipChance: 10, summary: "Partly cloudy" });
    expect(describeWeather(w)).toBe("Partly cloudy, high 72°F / low 52°F");
  });
  it("returns null when the API fails", async () => {
    const fail = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    expect(await fetchDayWeather("2026-10-26", "America/Chicago", undefined, fail)).toBeNull();
  });
});

describe("sub-categories", () => {
  it("keep each sub-category under its parent, parents first", () => {
    expect(categoriesFor(["Tops", "Golf: Polos", "Tops: Polos", "Shoes"], [{ category: "Tops:T-Shirts" }, { category: "Hats" }])).toEqual([
      "Tops",
      "Tops: Polos",
      "Tops: T-Shirts",
      "Golf",
      "Golf: Polos",
      "Shoes",
      "Hats",
    ]);
    expect(categoryTree(["Tops: Polos"])).toEqual([{ name: "Tops", subs: ["Tops: Polos"] }]);
  });
  it("a parent covers its sub-categories, not look-alikes", () => {
    expect(inCategory("Tops: Polos", "Tops")).toBe(true);
    expect(inCategory("tops: polos", "Tops: Polos")).toBe(true);
    expect(inCategory("Topsoil", "Tops")).toBe(false);
    expect(inCategory("Tops", "Tops: Polos")).toBe(false);
    expect(topCategory("Golf: Shorts")).toBe("Golf");
    expect(categoryLeaf("Golf: Shorts")).toBe("Shorts");
  });
  it("renames a parent with its sub-categories, and moves one under another", () => {
    expect(renamedCategory("Pants: Jeans", "Pants", "Bottoms")).toBe("Bottoms: Jeans");
    expect(renamedCategory("Overshirts", "Overshirts", "Tops: Overshirts")).toBe("Tops: Overshirts");
    expect(renamedCategory("Overshirts: Flannel", "Overshirts", "Tops: Overshirts")).toBe("Tops: Overshirts");
    expect(renamedCategory("Tops", "Pants", "Bottoms")).toBeNull();
    expect(applyCategoryRename(["Tops", "Tops: Polos", "Overshirts", "Shoes"], "Overshirts", "Tops: Overshirts")).toEqual(["Tops", "Tops: Polos", "Tops: Overshirts", "Shoes"]);
  });
  it("edits the list the way the settings screens do", () => {
    let list = addCategory(["Tops", "Shoes"], "Golf:Polos");
    expect(list).toEqual(["Tops", "Shoes", "Golf", "Golf: Polos"]);
    list = addCategory(list, "Tops: Polos");
    list = addCategory(list, "Tops: Linen Shirts");
    expect(moveTopCategory(list, "Golf", -1)).toEqual(["Tops", "Tops: Polos", "Tops: Linen Shirts", "Golf", "Golf: Polos", "Shoes"]);
    expect(moveSubCategory(list, "Tops: Linen Shirts", -1).slice(0, 3)).toEqual(["Tops", "Tops: Linen Shirts", "Tops: Polos"]);
    expect(removeCategory(list, "Tops")).toEqual(["Shoes", "Golf", "Golf: Polos"]);
    expect(removeCategory(list, "Tops: Polos")).toEqual(["Tops", "Tops: Linen Shirts", "Shoes", "Golf", "Golf: Polos"]);
    expect(planCategoryRename("Tops: Polos", "Knit polos")).toEqual({ to: "Tops: Knit polos" });
    expect(planCategoryRename("Overshirts", "Tops: Overshirts")).toEqual({ to: "Tops: Overshirts" });
    expect(planCategoryRename("Tops", "Tops: Shirts")).toEqual({ error: "Can't move Tops inside itself" });
    expect(planCategoryRename("Tops", "tops")).toBeNull();
  });
  it("splits a parent's pieces by sub-category for the closet", () => {
    const items = [
      { id: "1", category: "Tops" },
      { id: "2", category: "Tops: Polos" },
      { id: "3", category: "Tops: Henleys" },
    ];
    const parts = subCategoryParts("Tops", items, categoryTree(["Tops", "Tops: Polos"]));
    expect(parts.map(([sub, l]) => [sub, l.map((i) => i.id)])).toEqual([
      [null, ["1"]],
      ["Tops: Polos", ["2"]],
      ["Tops: Henleys", ["3"]],
    ]);
  });
});
