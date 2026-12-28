import { describe, expect, it } from "vitest";
import { groceries, rankDishes, type Dish } from "@/lib/menu/rank";
import { missingForDinner } from "@/lib/shopping/bought";
import type { MenuEntryInput, MenuIngredient } from "@/lib/shopping/from-menu";
import { dishDiff, versionTitle } from "@/lib/recipes/dish-change";
import type { IngredientRow } from "@/lib/mcp/recipe-edit";

const dish = (id: string, ingredients: string[], over: Partial<Dish> = {}): Dish => ({
  id,
  title: id,
  tags: [],
  minutes: 30,
  activeMinutes: 20,
  favorite: false,
  rating: null,
  prioritized: false,
  ingredients,
  ...over,
});
const MONDAY = "2027-01-04";
const order = (dishes: Dish[], bought: string[]) => rankDishes(dishes, bought, MONDAY).map((d) => d.id);

describe("another dinner for one day", () => {
  const week = ["Kyllingfilet", "Paprika", "Hvitløk", "Løk", "Ris", "Brokkoli", "Gulrot", "Lime"];

  it("puts dishes that share a lot, and dishes that need little extra, above the rest", () => {
    const wok = dish("wok", ["Kyllingfilet", "Paprika", "Hvitløk", "Brokkoli", "Gulrot", "Lime", "Nudler", "Østerssaus"]);
    const soup = dish("suppe", ["Løk", "Gulrot", "Hvitløk", "Røde linser"]);
    const big = dish("stor", ["Løk", "Paprika", "Ris", "Lam", "Aprikos", "Mandler", "Mynte", "Yoghurt"]);
    const none = dish("ingen", ["Pasta", "Pesto", "Mozzarella", "Tomat"]);
    expect(order([none, big, soup, wok], week)).toEqual(["wok", "suppe", "stor", "ingen"]);
  });

  it("lets a favourite win when the groceries are about equal, but not over a much better match", () => {
    const plain = dish("a", ["Løk", "Ris", "Kyllingfilet", "Curry"]);
    const loved = dish("b", ["Løk", "Ris", "Kokosmelk", "Curry"], { favorite: true });
    const far = dish("c", ["Pasta", "Pesto", "Mozzarella", "Tomat"], { favorite: true, rating: 5 });
    expect(order([plain, loved, far], week)).toEqual(["b", "a", "c"]);
  });

  it("uses the stars the same way, and puts disliked dishes last", () => {
    const same = ["Løk", "Ris"];
    expect(order([dish("to", same, { rating: 2 }), dish("ukjent", same), dish("fem", same, { rating: 5 })], week)).toEqual(["fem", "ukjent", "to"]);
  });

  it("goes by what they like when nothing else is planned", () => {
    expect(order([dish("liten", ["Pasta"]), dish("elsket", ["Løk", "Ris", "Lam", "Mynte"], { favorite: true })], [])).toEqual(["elsket", "liten"]);
  });

  it("doesn't count salt, pepper and oil, and tells what must be bought", () => {
    expect([...groceries(["Salt", "Hel sort pepper", "Olje til steking", "Olivenolje", "Sesamolje", "Cayennepepper"]).values()]).toEqual(["Sesamolje", "Cayennepepper"]);
    const [d] = rankDishes([dish("x", ["Kjøttdeig av storfe", "Salt", "Nudler"])], ["Kjøttdeig"], MONDAY);
    expect(d).toMatchObject({ total: 2, shared: 1, extra: ["Nudler"] });
  });
});

describe("a dinner swapped after the order", () => {
  const ing = (name: string, quantity: number | null, unit: string | null): MenuIngredient => ({ id: name, name, quantity, unit, category: "annet", optional: false, note: null, alternatives: [] });
  const entry = (id: string, ingredients: MenuIngredient[]): MenuEntryInput & { id: string } => ({
    id,
    recipeTitle: id,
    baseServings: 2.5,
    adults: 2,
    children: 1,
    includeOptional: false,
    chosenAlternatives: {},
    ingredients,
  });
  const rice = entry("ris", [ing("Ris", 300, "g"), ing("Laks", 400, "g")]);
  const wok = entry("wok", [ing("Ris", 300, "g"), ing("Nudler", 250, "g"), ing("Salt", 1, "ts")]);
  const lines = (have: Parameters<typeof missingForDinner>[2]) => missingForDinner([rice, wok], "wok", have).map((l) => [l.name, l.quantity, l.unit]);

  it("asks only for what this dinner lacks", () => {
    expect(lines([{ name: "Ris", quantity: 300, unit: "g" }, { name: "Laks", quantity: 400, unit: "g" }])).toEqual([
      ["Ris", 300, "g"],
      ["Nudler", 250, "g"],
    ]);
  });

  it("uses what was bought for the dinner it replaced", () => {
    expect(lines([{ name: "Ris", quantity: 1, unit: "kg" }, { name: "Nudler", quantity: 250, unit: "g" }])).toEqual([]);
  });

  it("never asks for more than the dinner takes, even when other things weren't bought", () => {
    expect(lines([])).toEqual([
      ["Ris", 300, "g"],
      ["Nudler", 250, "g"],
    ]);
  });
});

describe("a changed dish", () => {
  const row = (name: string, quantity: number | null, unit: string | null): IngredientRow => ({ name, quantity, unit, category: "annet", optional: false, note: null, alternatives: [] });

  it("shows what comes in, goes out and changes, in the amounts for this dinner", () => {
    const before = [row("Kidneybønner", 2, "boks"), row("Løk", 1, "stk"), row("Hakkede tomater", 400, "g")];
    const after = [row("Kjøttdeig", 400, "g"), row("Løk", 2, "stk"), row("Hakkede tomater", 400, "g")];
    expect(dishDiff(before, after, 2)).toEqual({ added: ["800 g kjøttdeig"], removed: ["kidneybønner"], amounts: ["løk: 2 stk → 4 stk"] });
  });

  it("gets a name of its own only when it needs one", () => {
    expect(versionTitle("Chili con carne", "Chili sin carne")).toBe("Chili con carne");
    expect(versionTitle("Shakshuka", "Shakshuka")).toBe("Shakshuka (vår variant)");
  });
});
