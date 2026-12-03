import { describe, expect, it } from "vitest";
import { parseQuickInput, odaSearchUrl } from "@/lib/shopping/parse-input";
import { buildShoppingFromMenu, type MenuEntryInput } from "@/lib/shopping/from-menu";

describe("parseQuickInput", () => {
  it("splits several items and reads amounts", () => {
    const items = parseQuickInput("melk, 2 brød og 500 g kjøttdeig");
    expect(items.map((i) => [i.name, i.quantity, i.unit, i.category])).toEqual([
      ["Melk", null, null, "meieri"],
      ["Brød", 2, null, "brod"],
      ["Kjøttdeig", 500, "g", "kjott-fisk"],
    ]);
  });
  it("understands trailing counts", () => {
    expect(parseQuickInput("egg x12")[0]).toMatchObject({ name: "Egg", quantity: 12 });
    expect(parseQuickInput("bananer 6")[0]).toMatchObject({ name: "Bananer", quantity: 6 });
  });
  it("ignores empty parts and bare numbers", () => {
    expect(parseQuickInput(" , 3 ,")).toEqual([]);
  });
  it("links to Oda search", () => {
    expect(odaSearchUrl("rømme lett")).toBe("https://oda.com/no/search/products/?q=r%C3%B8mme%20lett");
  });
});

const ing = (over: Partial<MenuEntryInput["ingredients"][number]>) => ({
  id: Math.random().toString(),
  name: "x",
  quantity: null,
  unit: null,
  category: "annet",
  optional: false,
  note: null,
  alternatives: [],
  ...over,
});

describe("buildShoppingFromMenu", () => {
  it("scales, merges across recipes and separates optional and pantry items", () => {
    const onion = ing({ id: "a", name: "Løk", quantity: 1, unit: "stk", category: "frukt-gront" });
    const entries: MenuEntryInput[] = [
      {
        recipeTitle: "Taco",
        baseServings: 2.5,
        adults: 2,
        children: 1,
        includeOptional: false,
        chosenAlternatives: {},
        ingredients: [
          onion,
          ing({ id: "b", name: "Kjøttdeig", quantity: 400, unit: "g", alternatives: [{ name: "Kyllingkjøttdeig", quantity: 400, unit: "g" }] }),
          ing({ id: "c", name: "Salt" }),
          ing({ id: "d", name: "Koriander", optional: true }),
        ],
      },
      {
        recipeTitle: "Suppe",
        baseServings: 2.5,
        adults: 4,
        children: 2,
        includeOptional: false,
        chosenAlternatives: {},
        ingredients: [{ ...onion, id: "e" }],
      },
    ];
    const list = buildShoppingFromMenu(entries);
    const byName = Object.fromEntries(list.map((i) => [i.name, i]));
    expect(byName["Løk"].quantity).toBe(3);
    expect(byName["Løk"].note).toBe("Til Taco, Suppe");
    expect(byName["Kjøttdeig"].alternatives).toBe("eller Kyllingkjøttdeig");
    expect(byName["Salt"].optional).toBe(true);
    expect(byName["Koriander"].optional).toBe(true);
  });

  it("uses the chosen alternative", () => {
    const list = buildShoppingFromMenu([
      {
        recipeTitle: "Taco",
        baseServings: 2.5,
        adults: 2,
        children: 1,
        includeOptional: true,
        chosenAlternatives: { b: 0 },
        ingredients: [ing({ id: "b", name: "Kjøttdeig", quantity: 400, unit: "g", alternatives: [{ name: "Bønner", quantity: 2, unit: "boks" }] })],
      },
    ]);
    expect(list[0]).toMatchObject({ name: "Bønner", quantity: 2, unit: "boks", alternatives: "eller Kjøttdeig" });
  });
});

import { applyOp } from "@/lib/shopping/offline";

describe("offline queue", () => {
  it("replays inserts, updates and deletes idempotently", () => {
    let items: { id: string; name: string; checked?: boolean }[] = [{ id: "1", name: "Melk" }];
    items = applyOp(items, { kind: "insert", row: { id: "2", name: "Brød" } });
    items = applyOp(items, { kind: "insert", row: { id: "2", name: "Brød" } });
    items = applyOp(items, { kind: "update", id: "1", patch: { checked: true } });
    expect(items).toEqual([{ id: "1", name: "Melk", checked: true }, { id: "2", name: "Brød" }]);
    expect(applyOp(items, { kind: "delete", ids: ["1"] })).toEqual([{ id: "2", name: "Brød" }]);
  });
});
