import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifyRecipe } from "@/lib/ai/classify";
import { againstDiet } from "@/lib/ai/diet";
import { hasAnthropicKey } from "@/lib/ai/config";
import { joinNames, rankSides, type Side } from "@/lib/recipes/meals";
import { foodSettings } from "@/lib/shopping/prices-server";
import { groceries } from "./rank";

type Ctx = { admin: SupabaseClient; householdId: string; userId: string };

export type SideOption = { id: string; title: string };
export type SideChoices = {
  chosen: SideOption[];
  /** What suits this dinner, best first. */
  suggested: SideOption[];
  /** Everything else that can stand beside a dinner. */
  sides: SideOption[];
  desserts: SideOption[];
};

export const MAX_SIDES = 6;
const option = ({ id, title }: SideOption): SideOption => ({ id, title });

type EntryRow = {
  id: string;
  plan_id: string;
  recipe_id: string | null;
  leftover_of: string | null;
  recipe: { goes_with: string[] | null; based_on: string | null } | null;
};

/** The recipe this dinner is made from; for leftovers, the dish they are the rest of. */
async function dishOf(ctx: Ctx, entryId: string) {
  const read = async (id: string) =>
    (
      await ctx.admin
        .from("meal_plan_entries")
        .select("id, plan_id, recipe_id, leftover_of, recipe:recipes(goes_with, based_on)")
        .eq("id", id)
        .eq("household_id", ctx.householdId)
        .maybeSingle()
    ).data as unknown as EntryRow | null;
  const entry = await read(entryId);
  if (!entry) return null;
  return { entry, dish: entry.recipe_id || !entry.leftover_of ? entry : ((await read(entry.leftover_of)) ?? entry) };
}

/** Side dishes and desserts for one dinner: what is chosen, what suits, and the rest. Null when there is no such dinner. */
export async function sideChoices(ctx: Ctx, entryId: string): Promise<SideChoices | null> {
  const found = await dishOf(ctx, entryId);
  if (!found) return null;
  const { entry, dish } = found;
  type Row = { id: string; title: string; meals: string[]; side_kinds: string[]; favorite: boolean; ingredients: { name: string; optional: boolean }[] };
  const [{ data: rows }, { data: chosenRows }, { data: week }, { data: before }, { diet }] = await Promise.all([
    ctx.admin
      .from("recipes")
      .select("id, title, meals, side_kinds, favorite, ingredients:recipe_ingredients(name, optional)")
      .eq("household_id", ctx.householdId)
      .eq("archived", false)
      .overlaps("meals", ["siderett", "dessert"])
      .order("title"),
    ctx.admin.from("meal_plan_sides").select("recipe:recipes(id, title, side_kinds)").eq("entry_id", entry.id).order("created_at"),
    ctx.admin.from("meal_plan_entries").select("recipe:recipes(ingredients:recipe_ingredients(name))").eq("plan_id", entry.plan_id),
    // What they had with it before. A version of a dish counts as the dish.
    dish.recipe_id
      ? ctx.admin
          .from("meal_plan_sides")
          .select("recipe_id, entry:meal_plan_entries!inner(recipe_id)")
          .eq("household_id", ctx.householdId)
          .neq("entry_id", entry.id)
          .in("entry.recipe_id", [dish.recipe_id, dish.recipe?.based_on].filter(Boolean))
          .limit(200)
      : Promise.resolve({ data: [] }),
    foodSettings(ctx.admin, ctx.householdId),
  ]);
  // Pancakes are a dessert too, but not beside pancakes.
  const all = ((rows ?? []) as unknown as Row[]).filter((r) => r.id !== dish.recipe_id && r.id !== dish.recipe?.based_on);
  const chosen = ((chosenRows ?? []) as unknown as { recipe: { id: string; title: string; side_kinds: string[] } }[]).map((c) => c.recipe);

  let goesWith = dish.recipe?.goes_with ?? null;
  if (goesWith === null && dish.recipe_id && all.length) goesWith = (await classifyRecipe(ctx.admin, ctx, dish.recipe_id))?.goes_with ?? null;

  const have = groceries(((week ?? []) as unknown as { recipe: { ingredients: { name: string }[] } | null }[]).flatMap((e) => e.recipe?.ingredients.map((i) => i.name) ?? []));
  const paired = (id: string) => (before ?? []).filter((b) => b.recipe_id === id).length;
  const ranked = rankSides(
    goesWith ?? [],
    all.map((r): Side => ({
      id: r.id,
      title: r.title,
      meals: r.meals,
      kinds: r.side_kinds,
      favorite: r.favorite,
      paired: paired(r.id),
      extra: [...groceries(r.ingredients.filter((i) => !i.optional).map((i) => i.name)).keys()].filter((k) => !have.has(k)).length,
    })),
    chosen.map((c) => ({ id: c.id, kinds: c.side_kinds })),
  ).slice(0, 8);
  let bad = new Set<string>();
  if (diet && ranked.length && hasAnthropicKey()) {
    const dishes = ranked.map((r) => ({ id: r.id, title: r.title, ingredients: all.find((a) => a.id === r.id)!.ingredients.map((i) => i.name) }));
    bad = await againstDiet(ctx.admin, ctx, dishes, diet);
  }
  const suggested = ranked.filter((r) => !bad.has(r.id)).slice(0, 4);
  const shown = new Set([...chosen, ...suggested].map((s) => s.id));
  const rest = all.filter((r) => !shown.has(r.id));
  return {
    chosen: chosen.map(option),
    suggested: suggested.map(option),
    sides: rest.filter((r) => r.meals.includes("siderett")).map(option),
    desserts: rest.filter((r) => r.meals.includes("dessert") && !r.meals.includes("siderett")).map(option),
  };
}

/** Another dish is coming on the day: side dishes that suit it (and desserts) stay, the rest go. Returns what to tell. */
export async function sidesFollow(ctx: { admin: SupabaseClient; householdId: string }, entryId: string, nextRecipeId: string | null): Promise<string | null> {
  const [{ data }, { data: next }] = await Promise.all([
    ctx.admin.from("meal_plan_sides").select("id, recipe:recipes(title, meals, side_kinds)").eq("entry_id", entryId).eq("household_id", ctx.householdId),
    nextRecipeId ? ctx.admin.from("recipes").select("goes_with").eq("id", nextRecipeId).eq("household_id", ctx.householdId).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const rows = (data ?? []) as unknown as { id: string; recipe: { title: string; meals: string[]; side_kinds: string[] } }[];
  const suits = (next?.goes_with as string[] | null | undefined) ?? [];
  const gone = rows.filter((r) => !r.recipe.meals.includes("dessert") && !r.recipe.side_kinds.some((k) => suits.includes(k)));
  if (!gone.length) return null;
  await ctx.admin.from("meal_plan_sides").delete().in("id", gone.map((r) => r.id));
  return `${joinNames(gone.map((r) => r.recipe.title))} hørte til den forrige retten og er tatt bort.`;
}
