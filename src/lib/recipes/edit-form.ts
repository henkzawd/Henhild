import { ToolError } from "@/lib/mcp/common";
import { planRecipeEdit, servingsOf, type IngredientRow, type RecipeEdit, type RecipeRow } from "@/lib/mcp/recipe-edit";
import { z } from "zod";
import { MEALS, SIDE_KINDS } from "./meals";
import { parseNumber } from "./parse-ingredient";

/** «Endre oppskrift»: the recipe as text fields, and back to the change that is saved. */
const text = (max: number) => z.string().max(max);
export const RecipeFormSchema = z.object({
  title: text(200),
  description: text(2000),
  totalMinutes: text(10),
  activeMinutes: text(10),
  difficulty: z.enum(["", "enkel", "middels", "krevende"]),
  meals: z.array(z.enum(MEALS)),
  sideKinds: z.array(z.enum(SIDE_KINDS)),
  goesWith: z.array(z.enum(SIDE_KINDS)),
  adults: text(10),
  children: text(10),
  ingredients: z.array(z.object({ amount: text(20), unit: text(40), name: text(200), note: text(500), optional: z.boolean() })).max(80),
  /** One step per line. */
  steps: text(20000),
});
export type RecipeForm = z.infer<typeof RecipeFormSchema>;

const line = (s: string) => s.replace(/\s+/g, " ").trim();
const amountText = (q: number | string | null) => (q === null ? "" : String(Math.round(Number(q) * 100) / 100).replace(".", ","));
const lines = (s: string) => s.split("\n").map(line).filter(Boolean);

export function recipeToForm(recipe: RecipeRow, ingredients: IngredientRow[]): RecipeForm {
  const servings = servingsOf(recipe);
  return {
    title: recipe.title,
    description: recipe.description ?? "",
    totalMinutes: recipe.total_minutes?.toString() ?? "",
    activeMinutes: recipe.active_minutes?.toString() ?? "",
    difficulty: (recipe.difficulty ?? "") as RecipeForm["difficulty"],
    meals: (recipe.meals ?? ["middag"]) as RecipeForm["meals"],
    sideKinds: (recipe.side_kinds ?? []) as RecipeForm["sideKinds"],
    goesWith: (recipe.goes_with ?? []) as RecipeForm["goesWith"],
    adults: String(servings.voksne),
    children: String(servings.barn),
    ingredients: ingredients.map((i) => ({ amount: amountText(i.quantity), unit: i.unit ?? "", name: i.name, note: i.note ?? "", optional: i.optional })),
    steps: (recipe.steps ?? []).map(line).join("\n"),
  };
}

/** "1,5", "½", "1/2" and "1 1/2" as a number; undefined when it isn't one. */
function parseAmount(value: string): number | null | undefined {
  if (!value) return null;
  const parts = value.split(" ").map(parseNumber);
  if (parts.length > 2 || parts.some((n) => n === null)) return undefined;
  if (parts.length === 2 && parts[1]! >= 1) return undefined;
  return parts.reduce<number>((sum, n) => sum + n!, 0);
}

/** What the family changed in the form, or a message about what to fix. Untouched fields are left as they are. */
export function formToEdit(form: RecipeForm, recipe: RecipeRow, current: IngredientRow[]): { edit: RecipeEdit | null } | { error: string } {
  const before = recipeToForm(recipe, current);
  const args: Record<string, unknown> = {};

  const title = line(form.title);
  if (!title) return { error: "Oppskriften trenger et navn." };
  if (title !== line(before.title)) args.tittel = title;
  if (form.description.trim() !== before.description.trim()) args.beskrivelse = form.description.trim() || null;

  const whole = (s: string) => (/^\d{1,4}$/.test(s.trim()) ? Number(s) : null);
  for (const [field, arg] of [["totalMinutes", "total_min"], ["activeMinutes", "aktiv_min"]] as const) {
    if (form[field].trim() === before[field]) continue;
    const n = whole(form[field]);
    if (n === null && form[field].trim()) return { error: "Tiden må være et helt antall minutter." };
    args[arg] = n || null;
  }
  const total = "total_min" in args ? (args.total_min as number | null) : recipe.total_minutes;
  const active = "aktiv_min" in args ? (args.aktiv_min as number | null) : recipe.active_minutes;
  if (total !== null && active !== null && active > total) return { error: "Aktiv tid kan ikke være lengre enn total tid." };
  if (form.difficulty !== before.difficulty) args.vanskelighet = form.difficulty || null;

  const chosen = [...form.meals].sort().join();
  if (!chosen) return { error: "Velg minst én gruppe, for eksempel middag." };
  if (chosen !== [...before.meals].sort().join()) args.grupper = MEALS.filter((m) => form.meals.includes(m));
  if (form.sideKinds.join() !== before.sideKinds.join()) args.tilbehor_type = form.sideKinds;
  if (form.goesWith.join() !== before.goesWith.join()) args.passer_med = form.goesWith;

  if (form.adults.trim() !== before.adults || form.children.trim() !== before.children) {
    const adults = whole(form.adults);
    const children = whole(form.children || "0");
    if (adults === null || children === null || adults + children < 1 || adults > 30 || children > 30) {
      return { error: "Skriv hvor mange voksne og barn mengdene gjelder for." };
    }
    args.porsjoner = { voksne: adults, barn: children };
  }

  const rows = form.ingredients
    .map((i) => ({ amount: line(i.amount), unit: line(i.unit), name: line(i.name), note: line(i.note), optional: i.optional }))
    .filter((i) => i.name || i.amount || i.unit || i.note);
  const clean = before.ingredients.map((i) => ({ ...i, unit: line(i.unit), name: line(i.name), note: line(i.note) }));
  if (JSON.stringify(rows) !== JSON.stringify(clean)) {
    if (!rows.length) return { error: "Oppskriften trenger minst én ingrediens." };
    const items = [];
    for (const row of rows) {
      if (!row.name) return { error: "En av ingrediensene mangler navn." };
      // An amount shown rounded (⅓ as 0,33) keeps its exact value when it wasn't touched.
      const same = current.find((c, n) => clean[n].name === row.name && clean[n].amount === row.amount);
      const quantity = same ? (same.quantity === null ? null : Number(same.quantity)) : parseAmount(row.amount);
      if (quantity === undefined) return { error: `Mengden for «${row.name}» må være et tall, f.eks. 2, 1,5 eller 1/2.` };
      items.push({ navn: row.name, mengde: quantity, enhet: row.unit || null, merknad: row.note || null, valgfri: row.optional });
    }
    args.ingredienser = items;
  }

  const steps = lines(form.steps);
  if (steps.join("\n") !== before.steps) {
    if (!steps.length) return { error: "Oppskriften trenger minst ett steg." };
    args.fremgangsmate = steps;
  }

  if (!Object.keys(args).length) return { edit: null };
  try {
    const edit = planRecipeEdit(args, recipe, current);
    return { edit: edit.changed.length ? edit : null };
  } catch (err) {
    if (err instanceof ToolError) return { error: "Noe i oppskriften kunne ikke lagres. Se over feltene og prøv igjen." };
    throw err;
  }
}
