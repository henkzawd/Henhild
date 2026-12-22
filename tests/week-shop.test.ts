import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { fixedIsDue, mergeFixed, withFixed } from "@/lib/shopping/fixed";
import { lineCost, listCost, monthGoal, priceBook, unpriced, usedCost, type ItemPrice } from "@/lib/shopping/prices";
import { pricesFromCart } from "@/lib/shopping/prices-server";
import { buildShoppingFromMenu } from "@/lib/shopping/from-menu";
import { regularItems } from "@/lib/shopping/running-low";
import { isBatchFriendly, itemsForSimple, mealsFrom } from "@/lib/menu/leftovers";
import { inVariedThrees, type Candidate } from "@/lib/menu/server";

const price = (item_key: string, unit_base: string, pack_price: number | null, pack_amount: number | null = null, source: "oda" | "anslag" = "anslag"): ItemPrice => ({
  item_key,
  unit_base,
  product: null,
  pack_price,
  pack_amount,
  source,
  updated_at: "2026-12-22T00:00:00Z",
});
const line = (name: string, quantity: number | null = null, unit: string | null = null) => ({ name, quantity, unit });

describe("week sum", () => {
  const book = priceBook([price("melk", "ml", 25, 1000), price("løk", "stk", 24, 8), price("rømme", "beger", 18, 1), price("tryllepulver", "", null), price("såpe", "", 40)]);

  it("counts whole packs on the list, but only what is used in a dinner", () => {
    expect(lineCost(line("Melk", 3, "dl"), book)).toBe(25);
    expect(lineCost(line("Melk", 1.5, "l"), book)).toBe(50);
    expect(usedCost(line("Melk", 3, "dl"), book)).toBeCloseTo(7.5);
    // A hair over one pack is still one pack.
    expect(lineCost(line("Melk", 1.03, "l"), book)).toBe(25);
  });

  it("uses a price per pack when the list counts packs or has no amount", () => {
    expect(lineCost(line("Såpe", 2, "pk"), book)).toBe(80);
    expect(lineCost(line("Rømme"), book)).toBe(18);
    // 300 g can't be worked out from a price per beger.
    expect(lineCost(line("Rømme", 300, "g"), book)).toBeNull();
  });

  it("says how many lines lack a price, and asks about each thing only once", () => {
    const lines = [line("Melk", 1, "l"), line("Tryllepulver"), line("Kaffe"), line("kaffe")];
    expect(listCost(lines, book)).toEqual({ total: 25, missing: 3 });
    expect(unpriced(lines, book).map((l) => l.name)).toEqual(["Kaffe"]);
  });

  it("turns the week's goal into a month", () => expect(monthGoal(2000)).toBe(8700));

  it("remembers an Oda price both as sold and as the list measures it", () => {
    const learned = pricesFromCart(
      [{ name: "Løk", product: "Gul løk 1 kg", count: 1, price: 26, packAmount: 1, packUnit: "kg" }],
      [line("løk", 5, "stk")],
      [price("løk", "stk", 24, 8)],
    );
    expect(learned.map((p) => [p.base, p.packPrice, p.packAmount])).toEqual([
      ["g", 26, 1000],
      ["stk", 26, 8],
    ]);
  });
});

describe("fixed items", () => {
  it("weekly things always come, the rest when their time is nearly up", () => {
    expect(fixedIsDue({ interval_days: 7 }, "2026-12-21", "2026-12-22")).toBe(true);
    expect(fixedIsDue({ interval_days: 14 }, "2026-12-15", "2026-12-22")).toBe(false);
    expect(fixedIsDue({ interval_days: 14 }, "2026-12-11", "2026-12-22")).toBe(true);
    expect(fixedIsDue({ interval_days: 30 }, null, "2026-12-22")).toBe(true);
  });

  it("makes one line with enough for both the dinners and the fixed amount", () => {
    const melk = { name: "Melk", quantity: 3, unit: "dl", note: "Til Lasagne" };
    expect(mergeFixed(melk, { quantity: 2, unit: "l" })).toMatchObject({ quantity: 2.5, unit: "l", note: "Til Lasagne + fast vare" });
    expect(mergeFixed({ ...melk, quantity: 4, unit: null }, { quantity: 12, unit: "stk" })).toMatchObject({ quantity: 16 });
    // Can't be added up: keep the fixed amount and mention the dinner.
    expect(mergeFixed({ ...melk, name: "Egg", quantity: 4, unit: "stk" }, { quantity: 1, unit: "pk" })).toMatchObject({
      quantity: 1,
      unit: "pk",
      note: "Fast vare. I tillegg 4 stk til Lasagne",
    });
  });

  it("never adds a second line for the same thing", () => {
    const draft = { name: "Melk", quantity: 1, unit: "l", note: null, optional: false };
    const list = withFixed([draft], [{ name: "melk", quantity: 1, unit: "l", interval_days: 7 }, { name: "Bleier", quantity: null, unit: null, interval_days: 7 }], (f) => ({ ...draft, name: f.name }));
    expect(list.map((l) => [l.name, l.quantity, l.fixed])).toEqual([
      ["Melk", 2, true],
      ["Bleier", 1, true],
    ]);
  });

  it("are listed on their own page, but never as «snart tomt»", () => {
    const staple = { id: "1", name: "Bleier", buy_where: "liste" as const, store: null, merchant_key: null, interval_days: 7, snoozed_until: null, muted: false, fixed: true };
    const purchases = ["2026-11-01", "2026-11-08"].map((day) => ({ name: "Bleier", day, source: "app" }));
    const items = regularItems({ purchases, staples: [staple], onList: [], today: "2026-12-22" });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ fixed: true, due: false, lastBought: "2026-11-08" });
  });
});

describe("big batches", () => {
  const lasagne = {
    recipeTitle: "Lasagne",
    baseServings: 2.5,
    adults: 2,
    children: 1,
    includeOptional: false,
    chosenAlternatives: {},
    ingredients: [{ id: "a", name: "Kjøttdeig", quantity: 400, unit: "g", category: "kjott", optional: false, note: null, alternatives: [] }],
  };

  it("buys enough for the extra portions too", () => {
    expect(buildShoppingFromMenu([lasagne])[0].quantity).toBe(400);
    expect(buildShoppingFromMenu([{ ...lasagne, extraPortions: 2.5 }])[0].quantity).toBe(800);
    expect(mealsFrom(2, 1, 2.5)).toBe(2);
    expect(mealsFrom(2, 1, 0)).toBe(1);
  });

  it("puts ready-made dinners on the list as written, not scaled", () => {
    const list = buildShoppingFromMenu([{ ...lasagne, recipeTitle: "Fiskepinner", baseServings: 0, ingredients: [], items: ["1 pk fiskepinner", "3 stk gulrot"] }]);
    expect(list.map((l) => [l.name, l.quantity, l.unit])).toEqual([
      ["Fiskepinner", 1, "pk"],
      ["Gulrot", 3, "stk"],
    ]);
    expect(itemsForSimple("fiskepinner med potetmos")).toContain("1 pk fiskepinner");
    expect(itemsForSimple("Rester: fiskegrateng")).toEqual([]);
  });

  it("knows which dishes are good the day after", () => {
    expect(isBatchFriendly("Lasagne")).toBe(true);
    expect(isBatchFriendly("Bergensk fiskesuppe", ["fisk", "suppe"])).toBe(false);
    expect(isBatchFriendly("Smashburgere")).toBe(false);
  });

  it("offers different kinds of food in each group of three", () => {
    const c = (id: string, tag: string): Candidate => ({ id, title: id, minutes: null, rating: null, tags: [tag], ingredients: [], score: 0 });
    const picked = inVariedThrees([c("a", "kylling"), c("b", "kylling"), c("c", "fisk"), c("d", "vegetar"), c("e", "kylling")]);
    expect(picked.map((p) => p.id)).toEqual(["a", "c", "d", "b", "e"]);
  });
});
