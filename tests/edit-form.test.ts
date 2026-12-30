import { describe, expect, it } from "vitest";
import { formToEdit, recipeToForm, type RecipeForm } from "@/lib/recipes/edit-form";
import type { IngredientRow, RecipeRow } from "@/lib/mcp/recipe-edit";

const recipe: RecipeRow = {
  id: "r",
  title: "Kyllinggryte",
  description: null,
  total_minutes: 40,
  active_minutes: 20,
  difficulty: "enkel",
  tags: [],
  priority: "none",
  base_servings: "2.5",
  servings_adults: null,
  servings_children: null,
  steps: ["Stek kyllingen.", "Ha i\nkokosmelk."],
  source_url: null,
  source_name: null,
};
const ing = (name: string, over: Partial<IngredientRow> = {}): IngredientRow => ({ name, quantity: null, unit: null, category: "annet", optional: false, note: null, alternatives: [], ...over });
const ingredients = [
  ing("Kyllingfilet", { quantity: "500", unit: "g", category: "kjott-fisk", alternatives: [{ name: "Kyllinglår" }] }),
  ing("Smør", { quantity: 2, unit: "ss", category: "meieri" }),
  ing("Kokosmelk", { quantity: 1 / 3, unit: "boks" }),
  ing("Smør", { quantity: 1, unit: "ss", category: "meieri" }),
];

const edit = (change: (f: RecipeForm) => void, r = recipe, list = ingredients) => {
  const form = structuredClone(recipeToForm(r, list));
  change(form);
  return formToEdit(form, r, list);
};
const saved = (res: ReturnType<typeof edit>) => {
  if ("error" in res || !res.edit) throw new Error(`expected an edit, got ${JSON.stringify(res)}`);
  return res.edit;
};

describe("Endre oppskrift", () => {
  it("saves nothing when nothing was changed, also with the same item twice and steps over several lines", () => {
    expect(edit(() => {})).toEqual({ edit: null });
  });

  it("only changes what was edited", () => {
    const e = saved(edit((f) => { f.title = " Kyllinggryte med kokos "; f.difficulty = "middels"; f.totalMinutes = ""; }));
    expect(e.changes).toEqual({ title: "Kyllinggryte med kokos", difficulty: "middels", total_minutes: null });
    expect(e.ingredients).toBeNull();
    expect(e.note).toBe("Endret tittel, total tid, vanskelighetsgrad.");
  });

  it("keeps store section, alternatives and exact amounts, and reads fractions", () => {
    const e = saved(edit((f) => { f.ingredients[1].amount = "1 1/2"; f.ingredients.push({ amount: "2,5", unit: "dl", name: "ris", note: "kokt", optional: true }, { amount: "", unit: "", name: " ", note: "", optional: false }); }));
    expect(e.changes).toEqual({});
    expect(e.ingredients).toHaveLength(5);
    expect(e.ingredients![0]).toEqual({ ...ingredients[0], quantity: 500 });
    expect(e.ingredients![1].quantity).toBe(1.5);
    expect(e.ingredients![2].quantity).toBe(1 / 3);
    expect(e.ingredients![4]).toMatchObject({ name: "Ris", quantity: 2.5, unit: "dl", note: "kokt", optional: true });
  });

  it("notices a change to the first of two lines with the same item", () => {
    expect(saved(edit((f) => { f.ingredients[1].amount = "1"; })).ingredients![1].quantity).toBe(1);
  });

  it("changes portions and steps", () => {
    const e = saved(edit((f) => { f.adults = "4"; f.children = "0"; f.steps = "Stek.\n\nKok."; }));
    expect(e.changes).toEqual({ base_servings: 4, servings_adults: 4, servings_children: 0, steps: ["Stek.", "Kok."] });
  });

  it("changes groups and what goes with it, and keeps the order they were chosen in", () => {
    const e = saved(edit((f) => { f.meals = ["dessert", "middag"]; f.goesWith = ["salat", "brød"]; }));
    expect(e.changes).toEqual({ meals: ["middag", "dessert"], goes_with: ["salat", "brød"] });
    expect(edit((f) => { f.meals = []; })).toEqual({ error: "Velg minst én gruppe, for eksempel middag." });
  });

  it("explains what is wrong in plain words", () => {
    expect(edit((f) => { f.title = " "; })).toEqual({ error: "Oppskriften trenger et navn." });
    expect(edit((f) => { f.activeMinutes = "50"; })).toEqual({ error: "Aktiv tid kan ikke være lengre enn total tid." });
    expect(edit((f) => { f.totalMinutes = "en time"; })).toEqual({ error: "Tiden må være et helt antall minutter." });
    expect(edit((f) => { f.ingredients[0].amount = "litt"; })).toEqual({ error: "Mengden for «Kyllingfilet» må være et tall, f.eks. 2, 1,5 eller 1/2." });
    expect(edit((f) => { f.ingredients[0].name = ""; })).toEqual({ error: "En av ingrediensene mangler navn." });
    expect(edit((f) => { f.ingredients = []; })).toEqual({ error: "Oppskriften trenger minst én ingrediens." });
    expect(edit((f) => { f.adults = "0"; f.children = "0"; })).toHaveProperty("error");
  });

  it("works for a recipe that was saved with only a name", () => {
    const bare = { ...recipe, steps: [], total_minutes: null, active_minutes: null, difficulty: null };
    expect(edit(() => {}, bare, [])).toEqual({ edit: null });
    expect(saved(edit((f) => { f.ingredients.push({ amount: "", unit: "", name: "Salt", note: "", optional: false }); }, bare, [])).ingredients).toHaveLength(1);
  });
});
