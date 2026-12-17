import { describe, expect, it, vi } from "vitest";
import { planRecipeEdit, recipeOut, servingsOf, type IngredientRow, type RecipeRow } from "@/lib/mcp/recipe-edit";
import { ToolError } from "@/lib/mcp/common";
import { restoreChange } from "@/lib/recipes/versions";
import { buildShoppingFromMenu, type MenuIngredient } from "@/lib/shopping/from-menu";

// A tiny stand-in for the database, like in mcp.test.ts, plus rpc() for the save function.
const tables: Record<string, unknown> = {};
const calls: { table: string; op: string; value?: unknown }[] = [];
let rpcResult: { data: unknown; error: unknown } = { data: "version-1", error: null };
function query(table: string) {
  const result = { data: tables[table] ?? null, error: null, count: 0 };
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "or", "in", "ilike", "order", "limit", "not", "gte", "lte", "neq"]) chain[m] = () => chain;
  for (const op of ["insert", "update", "upsert", "delete"]) {
    chain[op] = (value: unknown) => {
      calls.push({ table, op, value });
      return chain;
    };
  }
  chain.single = chain.maybeSingle = () => Promise.resolve(result);
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return chain;
}
const rpc = vi.fn(async (name: string, params: unknown) => {
  calls.push({ table: name, op: "rpc", value: params });
  return rpcResult;
});
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: query, rpc }) }));

const { callTool } = await import("@/lib/mcp/tools");
const { mcpResponse } = await import("@/lib/mcp/server");
const ctx = { admin: { from: query, rpc } as never, householdId: "h", userId: "u" };
const ID = "11111111-2222-3333-4444-555555555555";

const recipe = (over: Partial<RecipeRow> = {}): RecipeRow => ({
  id: ID,
  title: "Kyllinggryte",
  description: "Mild og god",
  total_minutes: 40,
  active_minutes: 20,
  difficulty: "enkel",
  tags: ["kylling"],
  priority: "none",
  base_servings: 2.5,
  servings_adults: null,
  servings_children: null,
  steps: ["Stek kyllingen.", "Ha i kokosmelk."],
  source_url: null,
  source_name: "3. skift",
  ...over,
});
const ing = (name: string, over: Partial<IngredientRow> = {}): IngredientRow => ({
  name,
  quantity: null,
  unit: null,
  category: "annet",
  optional: false,
  note: null,
  alternatives: [],
  ...over,
});
// How an old recipe looks: names only, no amounts.
const oldIngredients = [ing("Kyllingfilet", { category: "kjott-fisk", alternatives: [{ name: "Kyllinglår" }] }), ing("Kokosmelk", { category: "torrvarer" }), ing("Koriander", { optional: true, category: "frukt-gront" })];

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ToolError);
    return (e as Error).message;
  }
  throw new Error("expected a ToolError");
};

describe("endre_oppskrift: validation", () => {
  it("refuses an empty ingredient list, negative amounts and items without a name", () => {
    expect(errorOf(() => planRecipeEdit({ ingredienser: [] }, recipe(), oldIngredients))).toMatch(/tom/);
    expect(errorOf(() => planRecipeEdit({ ingredienser: [{ navn: "Salt", mengde: -1 }] }, recipe(), oldIngredients))).toMatch(/negativ/);
    expect(errorOf(() => planRecipeEdit({ ingredienser: [{ mengde: 2 }] }, recipe(), oldIngredients))).toMatch(/mangler navn/);
    expect(errorOf(() => planRecipeEdit({ ingredienser: [{ navn: "Løk", mengde: "mye" }] }, recipe(), oldIngredients))).toMatch(/tall/);
  });

  it("keeps active time within total time, also against the stored value", () => {
    expect(errorOf(() => planRecipeEdit({ total_min: 30, aktiv_min: 45 }, recipe(), oldIngredients))).toMatch(/aktiv_min/);
    // Only total sent, but the stored active time (20) is more than the new total.
    expect(errorOf(() => planRecipeEdit({ total_min: 15 }, recipe(), oldIngredients))).toMatch(/aktiv_min \(20\)/);
    expect(planRecipeEdit({ total_min: 20 }, recipe(), oldIngredients).changes).toEqual({ total_minutes: 20 });
  });

  it("needs something to change, a real link and sensible portions", () => {
    expect(errorOf(() => planRecipeEdit({}, recipe(), oldIngredients))).toMatch(/Ingenting å endre/);
    expect(errorOf(() => planRecipeEdit({ kilde_url: "matprat.no/x" }, recipe(), oldIngredients))).toMatch(/https/);
    expect(errorOf(() => planRecipeEdit({ porsjoner: { voksne: 0, barn: 0 } }, recipe(), oldIngredients))).toMatch(/minst én/);
    expect(errorOf(() => planRecipeEdit({ tittel: "  " }, recipe(), oldIngredients))).toMatch(/tittel/);
    expect(errorOf(() => planRecipeEdit({ fremgangsmate: ["", " "] }, recipe(), oldIngredients))).toMatch(/tom/);
  });
});

describe("endre_oppskrift: partial update", () => {
  it("changes only what is sent", () => {
    const edit = planRecipeEdit({ tittel: "Mild kyllinggryte", endringsnotat: "Nytt navn" }, recipe(), oldIngredients);
    expect(edit.changes).toEqual({ title: "Mild kyllinggryte" });
    expect(edit.ingredients).toBeNull();
    expect(edit.changed).toEqual(["tittel"]);
    expect(edit.note).toBe("Nytt navn");
  });

  it("reports no change when the values are the same", () => {
    const edit = planRecipeEdit({ tittel: "Kyllinggryte", total_min: 40 }, recipe(), oldIngredients);
    expect(edit.changed).toEqual([]);
    expect(edit.summary).toMatch(/Ingen endringer/);
  });

  it("replaces ingredients with amounts, keeping store section and alternatives for the same item", () => {
    const edit = planRecipeEdit(
      {
        ingredienser: [
          { navn: "kyllingfilet", mengde: 500, enhet: "g" },
          { navn: "Kokosmelk", mengde: 1, enhet: "boks" },
          { navn: "Hvitløk", mengde: 2, enhet: "fedd", merknad: "finhakket" },
          { navn: "Koriander", mengde: null, enhet: null, valgfri: true },
        ],
        fremgangsmate: ["1. Stek kyllingen.", "Steg 2: Ha i resten.", "  "],
        porsjoner: { voksne: 2, barn: 2 },
        kilde_url: "https://example.com/gryte",
      },
      recipe(),
      oldIngredients,
    );
    expect(edit.ingredients).toEqual([
      { name: "Kyllingfilet", quantity: 500, unit: "g", category: "kjott-fisk", optional: false, note: null, alternatives: [{ name: "Kyllinglår" }] },
      { name: "Kokosmelk", quantity: 1, unit: "boks", category: "torrvarer", optional: false, note: null, alternatives: [] },
      { name: "Hvitløk", quantity: 2, unit: "fedd", category: "frukt-gront", optional: false, note: "finhakket", alternatives: [] },
      { name: "Koriander", quantity: null, unit: null, category: "frukt-gront", optional: true, note: null, alternatives: [] },
    ]);
    expect(edit.changes).toEqual({
      steps: ["Stek kyllingen.", "Ha i resten."],
      base_servings: 3,
      servings_adults: 2,
      servings_children: 2,
      source_url: "https://example.com/gryte",
    });
    expect(edit.changed).toEqual(["porsjoner", "ingredienser", "fremgangsmåte", "kilde-lenke"]);
    expect(edit.summary).toContain("4 ingredienser og 2 steg");
    expect(edit.summary).toContain("lagt til Hvitløk");
    expect(edit.summary).toContain("endret Kyllingfilet, Kokosmelk");
    // No note given: one is made from what changed.
    expect(edit.note).toBe("Endret porsjoner, ingredienser, fremgangsmåte, kilde-lenke.");
  });

  it("works out portions for old recipes that only stored a total", () => {
    expect(servingsOf(recipe())).toEqual({ voksne: 2, barn: 1 });
    expect(servingsOf(recipe({ base_servings: 4 }))).toEqual({ voksne: 4, barn: 0 });
    expect(servingsOf(recipe({ base_servings: "3", servings_adults: 2, servings_children: 2 }))).toEqual({ voksne: 2, barn: 2 });
  });
});

describe("endre_oppskrift: the tool, history and undo", () => {
  it("saves through the history function as Claude and logs it", async () => {
    tables.recipes = recipe();
    tables.recipe_ingredients = oldIngredients;
    tables.recipe_stats = null;
    tables.recipe_versions = { id: "version-1", created_at: "2026-12-17T10:00:00Z", author: "Claude", source: "claude", change_note: "La inn mengder" };
    tables.meal_plan_entries = [];
    calls.length = 0;
    rpcResult = { data: "version-1", error: null };

    const res = await callTool(ctx, "endre_oppskrift", {
      id: ID,
      ingredienser: [{ navn: "Kyllingfilet", mengde: 500, enhet: "g" }],
      endringsnotat: "La inn mengder",
    });
    expect(res.isError).toBeUndefined();
    const save = calls.find((c) => c.op === "rpc")!;
    expect(save.table).toBe("update_recipe_with_history");
    expect(save.value).toMatchObject({
      p_recipe_id: ID,
      p_household_id: "h",
      p_changes: {},
      p_ingredients: [{ name: "Kyllingfilet", quantity: 500, unit: "g", category: "kjott-fisk" }],
      p_note: "La inn mengder",
      p_author: "Claude",
      p_source: "claude",
    });
    const logged = calls.find((c) => c.table === "activity_log")!.value as { source: string; action: string };
    expect(logged).toMatchObject({ source: "claude", action: "edited_recipe" });
    const body = JSON.parse(res.content[0].text);
    expect(body.lagret).toBe(true);
    expect(body.oppsummering).toMatch(/fjernet Kokosmelk, Koriander/);
    expect(body.oppskrift.sist_endret).toEqual({ tid: "2026-12-17T10:00:00Z", av: "Claude", notat: "La inn mengder" });
  });

  it("gives clear errors and saves nothing when the id is wrong or saving fails", async () => {
    calls.length = 0;
    tables.recipes = null;
    const missing = await callTool(ctx, "endre_oppskrift", { id: ID, tittel: "X" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toMatch(/Fant ikke oppskriften/);
    expect((await callTool(ctx, "endre_oppskrift", { id: "ikke-en-id", tittel: "X" })).isError).toBe(true);

    tables.recipes = recipe();
    rpcResult = { data: null, error: { message: "boom" } };
    const failed = await callTool(ctx, "endre_oppskrift", { id: ID, tittel: "Ny tittel" });
    expect(failed.content[0].text).toMatch(/Ingenting ble endret/);
    expect(calls.some((c) => c.table === "activity_log")).toBe(false);
    rpcResult = { data: "version-1", error: null };
  });

  it("puts a version back as it was, with the ingredients from the copy", () => {
    const snapshot = {
      id: ID,
      household_id: "h",
      title: "Kyllinggryte",
      steps: ["Stek."],
      base_servings: 2.5,
      created_at: "x",
      ingredients: [{ id: "i1", recipe_id: ID, name: "Kokosmelk", quantity: 1, unit: "boks", category: "torrvarer", optional: false, note: null, alternatives: [] }],
    };
    expect(restoreChange({ snapshot, change_note: "La inn mengder" })).toEqual({
      changes: { title: "Kyllinggryte", steps: ["Stek."], base_servings: 2.5 },
      ingredients: [{ name: "Kokosmelk", quantity: 1, unit: "boks", category: "torrvarer", optional: false, note: null, alternatives: [] }],
      note: "Angret endringen «La inn mengder»",
    });
  });

  it("shows up in the connector's tool list", async () => {
    tables.api_tokens = { id: "k", user_id: "u", household_id: "h" };
    const req = new Request("https://x/api/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      headers: { Authorization: "Bearer 3sk_test" },
    });
    const list = await (await mcpResponse(req, null)).json();
    const tool = list.result.tools.find((t: { name: string }) => t.name === "endre_oppskrift");
    expect(tool.inputSchema.required).toEqual(["id"]);
    const init = await (
      await mcpResponse(
        new Request("https://x/api/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} }), headers: { Authorization: "Bearer 3sk_test" } }),
        null,
      )
    ).json();
    expect(init.result.instructions).toContain("endre_oppskrift");
  });
});

describe("hent_oppskrifter with the new fields", () => {
  it("lists amounts, portions and source, and still works for recipes without amounts", async () => {
    tables.recipes = [recipe({ base_servings: 4 })];
    tables.recipe_ingredients = [
      { ...ing("Kokosmelk", { quantity: "1", unit: "boks" }), recipe_id: ID },
      { ...ing("Koriander", { optional: true }), recipe_id: ID },
    ];
    tables.recipe_stats = [];
    const res = await callTool(ctx, "hent_oppskrifter", {});
    const [r] = JSON.parse(res.content[0].text);
    expect(r.porsjoner).toEqual({ voksne: 4, barn: 0 });
    expect(r.ingredienser).toEqual([
      { navn: "Kokosmelk", mengde: 1, enhet: "boks", valgfri: false },
      { navn: "Koriander", mengde: null, enhet: null, valgfri: true },
    ]);
    expect(r.antall_steg).toBe(2);
    expect(r.fremgangsmate).toBeUndefined();
  });

  it("gives the whole recipe with steps when asked by id", () => {
    const r = recipeOut(recipe(), [ing("Hvitløk", { quantity: 2, unit: "fedd", note: "finhakket" }), ing("Salt")], undefined, true) as Record<string, unknown> & {
      ingredienser: Record<string, unknown>[];
    };
    expect(r.fremgangsmate).toEqual(["Stek kyllingen.", "Ha i kokosmelk."]);
    expect(r.ingredienser[0]).toEqual({ navn: "Hvitløk", mengde: 2, enhet: "fedd", valgfri: false, merknad: "finhakket", tekst: "Hvitløk – 2 fedd" });
    expect(r.ingredienser[1].tekst).toBe("Salt");
    expect(r.sist_endret).toBeNull();
  });
});

describe("shopping list from recipes with and without amounts", () => {
  const mi = (id: string, name: string, quantity: number | null, unit: string | null, over: Partial<MenuIngredient> = {}): MenuIngredient => ({
    id,
    name,
    quantity,
    unit,
    category: "annet",
    optional: false,
    note: null,
    alternatives: [],
    ...over,
  });

  it("scales by adults and children, merges same item and unit, and marks optional items", () => {
    const list = buildShoppingFromMenu([
      {
        // Updated recipe for 2 adults + 1 child, made for 1 adult + 1 child on the day (factor 1.5 / 2.5 = 0.6).
        recipeTitle: "Kyllinggryte",
        baseServings: 2.5,
        adults: 1,
        children: 1,
        includeOptional: false,
        chosenAlternatives: {},
        ingredients: [
          mi("a", "Kyllingfilet", 500, "g"),
          mi("b", "Hvitløk", 2, "fedd"),
          mi("c", "Kokosmelk", 1, "boks"),
          mi("d", "Koriander", 1, "bunt", { optional: true }),
        ],
      },
      {
        // Old recipe: names only.
        recipeTitle: "Taco",
        baseServings: 2.5,
        adults: 2,
        children: 1,
        includeOptional: false,
        chosenAlternatives: {},
        ingredients: [mi("e", "Hvitløk", null, null), mi("f", "Kokosmelk", null, null), mi("g", "Tortilla", null, null)],
      },
      {
        recipeTitle: "Suppe",
        baseServings: 2.5,
        adults: 2,
        children: 1,
        includeOptional: false,
        chosenAlternatives: {},
        ingredients: [mi("h", "hvitløk", 3, "fedd")],
      },
    ]);
    const find = (name: string, unit: string | null) => list.find((i) => i.name.toLowerCase() === name.toLowerCase() && i.unit === unit);

    expect(find("Kyllingfilet", "g")).toMatchObject({ quantity: 300, optional: false, note: "Til Kyllinggryte" });
    // 2 fedd × 0.6 = 1.2 → 1 fedd, plus 3 fedd from the soup.
    expect(find("Hvitløk", "fedd")).toMatchObject({ quantity: 4, note: "Til Kyllinggryte, Suppe" });
    // Without amount it stays its own line (different unit).
    expect(find("Hvitløk", null)).toMatchObject({ quantity: null, note: "Til Taco" });
    expect(find("Kokosmelk", "boks")).toMatchObject({ quantity: 0.5 });
    expect(find("Tortilla", null)).toMatchObject({ quantity: null, optional: false });
    expect(find("Koriander", "bunt")).toMatchObject({ optional: true, quantity: 0.5 });
  });
});
