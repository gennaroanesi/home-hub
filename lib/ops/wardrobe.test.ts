import { describe, expect, it } from "vitest";
import type { OpContext } from "./context";
import { OPS, findOp, opJsonSchemas, parseOpInput, runOp, toolDefinition } from "./registry";
import type { OpDef } from "./define";

// In-memory stand-in for the Amplify data client: list/get/create/update
// over plain arrays, with filter support for the eq filters ops use.
function fakeClient(tables: Record<string, any[]>) {
  const matches = (row: any, filter: any) =>
    !filter || Object.entries(filter).every(([k, v]: [string, any]) => row[k] === v.eq);
  const model = (name: string) => ({
    list: async ({ filter }: any = {}) => ({ data: (tables[name] ?? []).filter((r) => matches(r, filter)), nextToken: null }),
    get: async ({ id }: any) => ({ data: (tables[name] ?? []).find((r) => r.id === id) ?? null }),
    create: async (row: any) => {
      const saved = { id: `new-${(tables[name] ??= []).length}`, ...row };
      tables[name].push(saved);
      return { data: saved };
    },
    update: async ({ id, ...patch }: any) => {
      const row = tables[name].find((r) => r.id === id);
      Object.assign(row, patch);
      return { data: row };
    },
  });
  return { models: new Proxy({}, { get: (_t, name: string) => model(name) }) };
}

function setup(items: any[] = []) {
  const tables: Record<string, any[]> = {
    homePerson: [{ id: "p1", name: "Gennaro" }],
    homeWardrobeProfile: [{ personId: "p1", categories: ["Tops", "Knitwear"] }],
    homeWardrobeItem: items.map((i) => ({ ownerPersonId: "p1", ...i })),
  };
  const stored: string[] = [];
  const ctx: OpContext = {
    client: fakeClient(tables),
    storage: {
      storeFromUrl: async (url, prefix) => {
        stored.push(url);
        return `${prefix}from-url-${stored.length}.jpg`;
      },
      copyUpload: async (key, prefix) => `${prefix}copied-${key.split("/").pop()}`,
    },
    actor: { via: "api", personName: "Gennaro" },
  };
  return { ctx, tables, stored };
}

const polo = { id: "i1", category: "Tops", name: "Cotton piqué polo", styleCode: "MPOL1028", url: "https://shop/polo", status: "KEEP", imageKeys: ["home/wardrobe/a.jpg"] };

describe("save_wardrobe_item", () => {
  it("creates a wishlist item for the actor, with photos from links", async () => {
    const { ctx, tables } = setup();
    const out: any = await runOp(ctx, "save_wardrobe_item", {
      name: " Merino polo ",
      category: "Knitwear",
      price: 315,
      colorHex: "",
      imageUrls: ["https://cdn/x.jpg"],
    });
    expect(out.error).toBeUndefined();
    expect(out.result.action).toBe("created");
    expect(tables.homeWardrobeItem[0]).toMatchObject({
      ownerPersonId: "p1",
      name: "Merino polo",
      status: "WISHLIST",
      season: "ALL",
      colorHex: null,
      imageKeys: ["home/wardrobe/from-url-1.jpg"],
    });
    expect(out.result.item.photoUrls).toHaveLength(1);
  });

  it("refuses a duplicate url or style code and returns the existing item", async () => {
    const { ctx } = setup([polo]);
    const out: any = await runOp(ctx, "save_wardrobe_item", { name: "Polo again", category: "Tops", styleCode: "mpol1028" });
    expect(out.error).toMatch(/Already in the wardrobe/);
    expect(out.details.existing.id).toBe("i1");
    const forced: any = await runOp(ctx, "save_wardrobe_item", { name: "Polo again", category: "Tops", styleCode: "mpol1028", allowDuplicate: true });
    expect(forced.result.action).toBe("created");
  });

  it("updates only the fields given and places new photos by photoMode", async () => {
    const { ctx, tables } = setup([polo]);
    const out: any = await runOp(ctx, "save_wardrobe_item", { itemId: "i1", status: "RETIRE", s3Keys: ["home/inventory/u.jpg"], photoMode: "main" });
    expect(out.result.action).toBe("updated");
    expect(tables.homeWardrobeItem[0]).toMatchObject({
      name: "Cotton piqué polo",
      status: "RETIRE",
      imageKeys: ["home/wardrobe/copied-u.jpg", "home/wardrobe/a.jpg"],
    });
  });

  it("takes the web's full photo list as imageKeys", async () => {
    const { ctx, tables } = setup([polo]);
    await runOp(ctx, "save_wardrobe_item", { personId: "p1", itemId: "i1", imageKeys: ["home/wardrobe/b.jpg", "home/wardrobe/a.jpg"] });
    expect(tables.homeWardrobeItem[0].imageKeys).toEqual(["home/wardrobe/b.jpg", "home/wardrobe/a.jpg"]);
    const bad: any = await runOp(ctx, "save_wardrobe_item", { itemId: "i1", imageKeys: ["home/documents/secret.pdf"] });
    expect(bad.error).toMatch(/imageKeys/);
  });

  it("reports every bad field at once and saves nothing", async () => {
    const { ctx, tables } = setup();
    const out: any = await runOp(ctx, "save_wardrobe_item", {
      name: "x",
      category: "Tops",
      status: "OWNED",
      price: -1,
      quantity: 1.5,
      url: "shop.com/x",
      colorHex: "navy",
      lastWornOn: "Oct 3",
    });
    expect(out.error.split("; ")).toHaveLength(6);
    expect(tables.homeWardrobeItem).toHaveLength(0);
  });

  it("needs a name and category to create, and a real itemId to update", async () => {
    const { ctx } = setup();
    expect(((await runOp(ctx, "save_wardrobe_item", { brand: "Sunspel" })) as any).error).toMatch(/name and category required/);
    expect(((await runOp(ctx, "save_wardrobe_item", { itemId: "nope", status: "KEEP" })) as any).error).toMatch(/No wardrobe item nope/);
  });
});

describe("list_wardrobe", () => {
  it("defaults to owned items and returns categories", async () => {
    const { ctx } = setup([polo, { id: "i2", category: "Knitwear", name: "Wish", status: "WISHLIST", price: 100 }]);
    const owned: any = await runOp(ctx, "list_wardrobe", {});
    expect(owned.result.items.map((i: any) => i.id)).toEqual(["i1"]);
    expect(owned.result.categories).toEqual(["Tops", "Knitwear"]);
    const wish: any = await runOp(ctx, "list_wardrobe", { status: "WISHLIST" });
    expect(wish.result.wishlistTotalUsd).toBe(100);
  });
});

describe("sub-categories", () => {
  const closet = () => {
    const s = setup([
      { id: "a", category: "Tops", name: "Piqué polo" },
      { id: "b", category: "Tops", name: "Oxford shirt" },
      { id: "c", category: "Overshirts", name: "Wool overshirt" },
      { id: "d", category: "Pants: Jeans", name: "501" },
    ]);
    s.tables.homeWardrobeProfile[0].id = "prof";
    s.tables.homeWardrobeProfile[0].categories = ["Tops", "Overshirts", "Pants", "Pants: Jeans"];
    return s;
  };

  it("moves pieces in bulk, adding a new sub-category to the list", async () => {
    const { ctx, tables } = closet();
    const out: any = await runOp(ctx, "move_wardrobe_items", { itemIds: ["a", "zzz"], category: "tops:Polos" });
    expect(out.result).toEqual({ moved: 1, category: "Tops: Polos", missing: ["zzz"] });
    expect(tables.homeWardrobeItem.find((i) => i.id === "a").category).toBe("Tops: Polos");
    expect(tables.homeWardrobeProfile[0].categories).toEqual(["Tops", "Tops: Polos", "Overshirts", "Pants", "Pants: Jeans"]);
    const tops: any = await runOp(ctx, "list_wardrobe", { category: "Tops", status: "ALL" });
    expect(tops.result.items.map((i: any) => i.id).sort()).toEqual(["a", "b"]);
  });

  it("edits pieces in bulk: only the fields given, skipping ones already so", async () => {
    const { ctx, tables } = closet();
    tables.homeWardrobeItem.find((i) => i.id === "b").status = "RETIRE";
    const out: any = await runOp(ctx, "update_wardrobe_items", { itemIds: ["a", "b", "zzz"], changes: { status: "RETIRE", category: "tops:knits", brand: "Sunspel" } });
    expect(out.result).toEqual({ updated: 2, changes: { status: "RETIRE", category: "Tops: knits", brand: "Sunspel" }, missing: ["zzz"] });
    expect(tables.homeWardrobeItem.find((i) => i.id === "a")).toMatchObject({ status: "RETIRE", category: "Tops: knits", brand: "Sunspel", name: "Piqué polo" });
    expect(tables.homeWardrobeProfile[0].categories).toContain("Tops: knits");
    const cleared: any = await runOp(ctx, "update_wardrobe_items", { itemIds: ["a"], changes: { brand: "" } });
    expect(cleared.result.updated).toBe(1);
    expect(tables.homeWardrobeItem.find((i) => i.id === "a").brand).toBeNull();
    const again: any = await runOp(ctx, "update_wardrobe_items", { itemIds: ["a"], changes: { status: "RETIRE" } });
    expect(again.result.updated).toBe(0);
    expect(((await runOp(ctx, "update_wardrobe_items", { itemIds: ["a"], changes: {} })) as any).error).toMatch(/Nothing to change/);
  });

  it("renames a parent with its sub-categories and moves one under another", async () => {
    const { ctx, tables } = closet();
    const moved: any = await runOp(ctx, "rename_wardrobe_category", { from: "overshirts", to: "Tops: Overshirts" });
    expect(moved.result).toEqual({ moved: 1, categories: ["Tops", "Tops: Overshirts", "Pants", "Pants: Jeans"] });
    expect(tables.homeWardrobeItem.find((i) => i.id === "c").category).toBe("Tops: Overshirts");
    await runOp(ctx, "rename_wardrobe_category", { from: "Pants", to: "Bottoms" });
    expect(tables.homeWardrobeItem.find((i) => i.id === "d").category).toBe("Bottoms: Jeans");
    expect(tables.homeWardrobeProfile[0].categories).toEqual(["Tops", "Tops: Overshirts", "Bottoms", "Bottoms: Jeans"]);
    const bad: any = await runOp(ctx, "rename_wardrobe_category", { from: "Tops", to: "Tops: Shirts" });
    expect(bad.error).toMatch(/inside itself/);
    const missing: any = await runOp(ctx, "rename_wardrobe_category", { from: "Hats", to: "Caps" });
    expect(missing.error).toMatch(/isn't one of/);
  });

  it("files a saved piece under the person's own spelling", async () => {
    const { ctx } = closet();
    const out: any = await runOp(ctx, "save_wardrobe_item", { itemId: "b", category: "pants:jeans" });
    expect(out.result).toMatchObject({ item: { category: "Pants: Jeans" } });
    expect(out.result.note).toBeUndefined();
  });
});

describe("get_trip_plan", () => {
  function tripSetup(planStatus: string | null) {
    const { ctx, tables } = setup([
      { ...polo, quantity: 4 },
      { id: "i2", category: "Pants", name: "Chino", brand: "Todd Snyder", color: "Stone" },
    ]);
    tables.homeTrip = [
      { id: "past", name: "Austin", startDate: "2020-01-01", endDate: "2020-01-02", participantIds: ["p1"] },
      { id: "t1", name: "Seattle", startDate: "2099-11-16", endDate: "2099-11-18", participantIds: ["p1"], destination: { city: "Seattle" } },
      { id: "t2", name: "Other person", startDate: "2099-01-01", endDate: "2099-01-02", participantIds: ["p9"] },
    ];
    tables.homeWardrobeTripPlan = planStatus
      ? [
          {
            id: "plan",
            tripId: "t1",
            personId: "p1",
            status: planStatus,
            updatedAt: "2099-01-01",
            capacity: "CARRY_ON",
            context: "Seattle",
            packItemIds: ["i1", "i2", "gone"],
            packedItemIds: ["i2"],
            weather: JSON.stringify([{ date: "2099-11-16", source: "TYPICAL", highF: 53, lowF: 40, precipChance: 30, summary: "Some rainy days" }]),
            looks: JSON.stringify([
              { date: "2099-11-16", title: "Travel", occasion: "Flight", itemIds: ["i1", "i2"], why: "Easy." },
              { date: "2099-11-17", title: "Office", occasion: null, itemIds: ["i1"], why: null },
            ]),
            tips: "Bring an umbrella.",
          },
        ]
      : [];
    return ctx;
  }

  it("defaults to the next trip the person is on and serves the saved plan", async () => {
    const out: any = await runOp(tripSetup("READY"), "get_trip_plan", {});
    expect(out.error).toBeUndefined();
    expect(out.result).toMatchObject({ trip: "Seattle", dates: "2099-11-16 to 2099-11-18", status: "READY", luggage: "CARRY_ON", tips: "Bring an umbrella." });
    // Items no longer in the closet drop out; copies follow the days worn.
    expect(out.result.packingList.map((p: any) => [p.id, p.copiesToPack, p.packed])).toEqual([
      ["i1", 2, false],
      ["i2", 1, true],
    ]);
    expect(out.result.looks[0].pieces).toEqual(["Cotton piqué polo", "Todd Snyder Chino (Stone)"]);
    expect(out.result.weather[0].forecast).toMatch(/Some rainy days/);
  });

  it("reports picks: counts by type, the chosen copies and the review", async () => {
    const ctx = tripSetup("READY");
    const plan = ((await ctx.client.models.homeWardrobeTripPlan.list({})).data as any[])[0];
    Object.assign(plan, {
      mode: "PICKED",
      perDay: false,
      pickedItemIds: ["i1", "i2"],
      pickedCopies: JSON.stringify({ i1: 3 }),
      review: JSON.stringify({ verdict: "GAPS", summary: "Thin on layers.", concerns: ["No jacket for 40°F nights"], add: [], leaveHome: [{ itemId: "i2", why: "Two pants is plenty" }] }),
    });
    const out: any = await runOp(ctx, "get_trip_plan", {});
    expect(out.result).toMatchObject({ startedFrom: "PICKED", perDay: false });
    expect(out.result.packingList.map((p: any) => [p.id, p.copiesToPack])).toEqual([
      ["i1", 3],
      ["i2", 1],
    ]);
    expect(out.result.counts).toMatch(/^3 \S+ · 1 Pants$/);
    expect(out.result.review).toEqual({
      verdict: "A few gaps",
      summary: "Thin on layers.",
      concerns: ["No jacket for 40°F nights"],
      add: [],
      leaveHome: [{ piece: "Todd Snyder Chino (Stone)", why: "Two pants is plenty" }],
    });
  });

  it("finds a trip by name or city, and says when there's no finished plan", async () => {
    expect(((await runOp(tripSetup("GENERATING"), "get_trip_plan", { tripName: "seattle" })) as any).result).toMatchObject({ status: "GENERATING" });
    expect(((await runOp(tripSetup(null), "get_trip_plan", { tripName: "Seattle" })) as any).result).toMatchObject({ status: "NONE" });
    expect(((await runOp(tripSetup(null), "get_trip_plan", { tripName: "Lisbon" })) as any).error).toMatch(/No trip matching/);
  });

  it("copies the packing list into a new trip checklist, by category, with copies", async () => {
    const ctx = tripSetup("READY");
    const out: any = await runOp(ctx, "add_trip_pack_to_checklist", { tripId: "t1" });
    expect(out.result).toMatchObject({ checklistName: "Packing · Gennaro", created: true, added: ["Cotton piqué polo ×2", "Todd Snyder Chino (Stone)"], skipped: [] });
    const lists = (await ctx.client.models.homeChecklist.list({})).data;
    expect(lists).toEqual([expect.objectContaining({ entityType: "TRIP", entityId: "t1" })]);
    const items = (await ctx.client.models.homeChecklistItem.list({})).data;
    expect(items.map((i: any) => [i.text, i.section, i.sortOrder])).toEqual([
      ["Cotton piqué polo ×2", "Tops", 0],
      ["Todd Snyder Chino (Stone)", "Pants", 1],
    ]);
  });

  it("adds picked pieces to an existing trip checklist, skipping lines already there", async () => {
    const ctx = tripSetup("READY");
    await ctx.client.models.homeChecklist.create({ id: "cl", entityType: "TRIP", entityId: "t1", name: "Packing" });
    await ctx.client.models.homeChecklistItem.create({ checklistId: "cl", text: "todd snyder chino (stone)", sortOrder: 4 });
    await ctx.client.models.homeChecklist.create({ id: "other", entityType: "TRIP", entityId: "t2", name: "Elsewhere" });

    const out: any = await runOp(ctx, "add_trip_pack_to_checklist", { tripName: "Seattle", checklistId: "cl", itemIds: ["i2"] });
    expect(out.result).toMatchObject({ created: false, added: [], skipped: ["Todd Snyder Chino (Stone)"] });
    const more: any = await runOp(ctx, "add_trip_pack_to_checklist", { tripName: "Seattle", checklistId: "cl" });
    expect(more.result.added).toEqual(["Cotton piqué polo ×2"]);
    const items = (await ctx.client.models.homeChecklistItem.list({ filter: { checklistId: { eq: "cl" } } })).data;
    expect(items.at(-1)).toMatchObject({ text: "Cotton piqué polo ×2", sortOrder: 5 });

    expect(((await runOp(ctx, "add_trip_pack_to_checklist", { tripId: "t1", checklistId: "other" })) as any).error).toMatch(/isn't on Seattle/);
    expect(((await runOp(tripSetup("GENERATING"), "add_trip_pack_to_checklist", { tripId: "t1" })) as any).error).toMatch(/No finished/);
  });
});

describe("registry", () => {
  it("parses runOp's AWSJSON input either way", () => {
    expect(parseOpInput('{"a":1}')).toEqual({ input: { a: 1 } });
    expect(parseOpInput({ a: 1 })).toEqual({ input: { a: 1 } });
    expect(parseOpInput(null)).toEqual({ input: {} });
    expect(parseOpInput("{nope")).toEqual({ error: "input must be JSON" });
  });

  it("keeps sensitive ops off the API and CLI", async () => {
    const { ctx } = setup();
    const op = findOp("list_wardrobe")!;
    const original = op.access;
    (op as { access: string }).access = "sensitive";
    try {
      expect(await runOp(ctx, "list_wardrobe", {})).toEqual({ error: "list_wardrobe isn't available over the API" });
      expect(((await runOp({ ...ctx, actor: { via: "whatsapp", personName: "Gennaro" } }, "list_wardrobe", {})) as any).result).toBeDefined();
    } finally {
      (op as { access: string }).access = original;
    }
  });

  it("rejects unknown ops and people", async () => {
    const { ctx } = setup();
    expect(await runOp(ctx, "nope", {})).toEqual({ error: "Unknown operation: nope" });
    expect(((await runOp(ctx, "list_wardrobe", { personName: "Nobody" })) as any).error).toMatch(/No person named/);
  });

  it("generates tool and API schemas for every op", () => {
    for (const op of OPS) {
      const def = op as unknown as OpDef;
      const tool = toolDefinition(def);
      expect(tool.input_schema.type).toBe("object");
      expect(tool.input_schema).not.toHaveProperty("$schema");
      expect(opJsonSchemas(def).output).toHaveProperty("properties");
    }
    const save = toolDefinition(findOp("save_wardrobe_item")!);
    expect((save.input_schema.properties as any).status.enum).toContain("WISHLIST");
  });
});

describe("looks and planning over the API", () => {
  const chino = { id: "i2", category: "Pants", name: "Chino", brand: "Todd Snyder", color: "Stone", status: "KEEP" };
  const wish = { id: "i3", category: "Shoes", name: "Loafers", status: "WISHLIST" };

  it("saves a look from closet pieces, lists it, and edits it", async () => {
    const { ctx, tables } = setup([polo, chino, wish]);
    const made: any = await runOp(ctx, "save_wardrobe_look", { title: " Weekend ", itemIds: ["i1", "i2", "i1"], occasion: "Weekend", note: "Easy", source: "SUGGESTED" });
    expect(made.error).toBeUndefined();
    expect(made.result.action).toBe("created");
    expect(tables.homeWardrobeLook[0]).toMatchObject({ ownerPersonId: "p1", title: "Weekend", itemIds: ["i1", "i2"], source: "SUGGESTED", sortOrder: 1 });
    expect(made.result.look.pieces.map((p: any) => p.label)).toEqual(["Cotton piqué polo", "Todd Snyder Chino (Stone)"]);

    const listed: any = await runOp(ctx, "list_wardrobe_looks", { query: "stone" });
    expect(listed.result.looks.map((l: any) => l.title)).toEqual(["Weekend"]);

    const id = made.result.look.id;
    const edited: any = await runOp(ctx, "save_wardrobe_look", { lookId: id, palette: "Navy + stone", note: null });
    expect(edited.result.action).toBe("updated");
    expect(tables.homeWardrobeLook[0]).toMatchObject({ palette: "Navy + stone", note: null, title: "Weekend" });
  });

  it("refuses pieces outside the closet, one-piece looks and missing fields", async () => {
    const { ctx } = setup([polo, chino]);
    const err = async (input: unknown) => ((await runOp(ctx, "save_wardrobe_look", input)) as any).error;
    expect(await err({ title: "X", itemIds: ["i1", "nope"] })).toMatch(/Not in Gennaro's closet: nope/);
    expect(await err({ title: "X", itemIds: ["i1"] })).toMatch(/at least two/);
    expect(await err({ itemIds: ["i1", "i2"] })).toMatch(/title is required/);
    expect(await err({ lookId: "ghost", title: "X" })).toMatch(/No look ghost/);
  });

  it("starts the trip planner in the background with the picks, and checks them first", async () => {
    const { ctx, tables } = setup([polo, chino, wish]);
    tables.homeTrip = [{ id: "t1", name: "Seattle", startDate: "2099-11-16", endDate: "2099-11-18", participantIds: ["p1"] }];
    const started: any[] = [];
    const withPlanner = { ...ctx, startTripPlan: async (args: any) => void started.push(args) };

    expect(((await runOp(ctx, "plan_trip_looks", {})) as any).error).toMatch(/isn't available/);
    expect(((await runOp(withPlanner, "plan_trip_looks", { pickedItemIds: ["i1", "i3"] })) as any).error).toMatch(/Not wearable pieces.*i3/);
    expect(((await runOp(withPlanner, "plan_trip_looks", { change: "lighter" })) as any).error).toMatch(/no finished plan/);

    const out: any = await runOp(withPlanner, "plan_trip_looks", { pickedItemIds: ["i1", "i2"], pickedCopies: { i1: 2 }, perDay: false, luggage: "PIECES", maxPieces: 8 });
    expect(out.result).toMatchObject({ status: "STARTED", trip: "Seattle", startedFrom: "PICKED" });
    expect(started[0]).toMatchObject({ tripId: "t1", personId: "p1", mode: "PICKED", pickedItemIds: ["i1", "i2"], pickedCopies: '{"i1":2}', perDay: false, capacity: "PIECES", maxPieces: 8, revision: null });

    // A plan already running isn't started twice.
    tables.homeWardrobeTripPlan = [{ id: "pl", tripId: "t1", personId: "p1", status: "GENERATING", updatedAt: new Date().toISOString() }];
    expect(((await runOp(withPlanner, "plan_trip_looks", {})) as any).error).toMatch(/already being made/);
  });
});
