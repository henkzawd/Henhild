import { afterEach, describe, expect, it, vi } from "vitest";
import { joinNames, rankSides, type Side } from "@/lib/recipes/meals";
import { sideInputs } from "@/lib/shopping/server";
import { missingForDinner } from "@/lib/shopping/bought";
import { buildShoppingFromMenu, type MenuEntryInput } from "@/lib/shopping/from-menu";

const parse = vi.fn();
vi.mock("@/lib/ai/run", () => ({ AiUnavailable: class extends Error {}, aiSession: async () => ({ client: { messages: { parse } }, record: async () => {} }) }));

const side = (id: string, kind: string, over: Partial<Side> = {}): Side => ({ id, title: id, meals: ["siderett"], kinds: [kind], favorite: false, paired: 0, extra: 0, ...over });
const salad = side("Grønn salat", "salat");
const tomato = side("Tomatsalat", "salat");
const bread = side("Hvitløksbrød", "brød");
const wedges = side("Potetbåter", "potet");
const ids = (list: Side[]) => list.map((s) => s.id);

describe("side dishes for a dinner", () => {
  it("suggests only what suits, one of each kind first", () => {
    expect(ids(rankSides(["salat", "brød"], [bread, tomato, wedges, salad], []))).toEqual(["Grønn salat", "Hvitløksbrød", "Tomatsalat"]);
  });

  it("puts what they had with it before first, then favourites", () => {
    expect(ids(rankSides(["salat", "brød"], [salad, { ...tomato, favorite: true }, { ...bread, paired: 2 }], []))).toEqual(["Hvitløksbrød", "Tomatsalat", "Grønn salat"]);
  });

  it("doesn't suggest a second salad, or anything for a dish that lacks nothing", () => {
    expect(ids(rankSides(["salat", "brød"], [salad, tomato, bread], [{ id: salad.id, kinds: ["salat"] }]))).toEqual(["Hvitløksbrød"]);
    expect(rankSides([], [salad, bread], [])).toEqual([]);
  });

  it("leaves desserts to be chosen by themselves", () => {
    expect(rankSides(["salat"], [side("Fruktsalat", "salat", { meals: ["dessert"] })], [])).toEqual([]);
  });

  it("names them in a sentence", () => {
    expect([joinNames([]), joinNames(["Salat"]), joinNames(["Salat", "Ris", "Brød"])]).toEqual(["", "Salat", "Salat, Ris og Brød"]);
  });
});

describe("shopping for side dishes", () => {
  const ing = (name: string, quantity: number, unit: string) => ({ id: name, name, quantity, unit, category: "annet", optional: false, note: null, alternatives: [] });
  const evening = { adults: 4, children: 2, sides: [{ recipe: { title: "Potetbåter", base_servings: 2.5, ingredients: [ing("Poteter", 800, "g")] } }] };
  const dinner: MenuEntryInput & { id: string } = { id: "d", recipeTitle: "Kylling", baseServings: 2.5, adults: 4, children: 2, extraPortions: 5, includeOptional: false, chosenAlternatives: {}, ingredients: [ing("Kylling", 500, "g")] };
  const entries = [dinner, ...sideInputs(evening).map((s) => ({ ...s, id: "d" }))];

  it("buys for those who eat that evening, also when the dish itself is a big batch", () => {
    expect(buildShoppingFromMenu(entries).map((l) => [l.name, l.quantity])).toEqual([
      ["Kylling", 2000],
      ["Poteter", 1600],
    ]);
  });

  it("asks only for the side dish when the dinner is bought already", () => {
    expect(missingForDinner(entries, "d", [{ name: "Kylling", quantity: 2000, unit: "g" }]).map((l) => l.name)).toEqual(["Poteter"]);
  });
});

describe("sorting a new recipe", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    parse.mockReset();
  });
  const saved: object[] = [];
  const row = { title: "Lasagne", description: null, tags: [], ingredients: [{ name: "Kjøttdeig", optional: false }] };
  const read = { eq: () => read, maybeSingle: async () => ({ data: row }) };
  const write = { eq: () => write, then: (done: (r: object) => void) => done({ error: null }) };
  const admin = { from: () => ({ select: () => read, update: (v: object) => (saved.push(v), write) }) } as never;
  const answer = (out: object) => parse.mockResolvedValue({ usage: {}, model: "m", stop_reason: "end_turn", parsed_output: out });
  const run = async (chosen?: ("siderett" | "middag")[]) => (await import("@/lib/ai/classify")).classifyRecipe(admin, { householdId: "h", userId: "u" }, "r", chosen);

  it("keeps the groups and what goes with it", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    answer({ grupper: ["middag"], tilbehor_type: ["salat"], passer_med: ["salat", "brød"] });
    expect(await run()).toEqual({ meals: ["middag"], side_kinds: [], goes_with: ["salat", "brød"] });
    expect(saved.pop()).toEqual({ meals: ["middag"], side_kinds: [], goes_with: ["salat", "brød"] });
  });

  it("never overrules what the family chose", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    answer({ grupper: ["middag"], tilbehor_type: ["salat"], passer_med: ["brød"] });
    expect(await run(["siderett"])).toEqual({ meals: ["siderett"], side_kinds: ["salat"], goes_with: [] });
  });

  it("lets the recipe be saved when Claude can't be asked", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(await run()).toBeNull();
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    vi.spyOn(console, "error").mockImplementation(() => {});
    parse.mockRejectedValue(new Error("nede"));
    expect(await run()).toBeNull();
  });
});
