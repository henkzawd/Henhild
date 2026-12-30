import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { ExtraUse } from "@/lib/menu/leftovers";
import type { Ingredient, Recipe, RecipeStats } from "./types";
import { latestVersion } from "./versions";

export type RecipeListItem = Recipe & { stats: RecipeStats | null; ingredientNames: string[] };

export async function listRecipes(): Promise<RecipeListItem[]> {
  const supabase = await createClient();
  const [{ data: recipes }, { data: stats }] = await Promise.all([
    supabase.from("recipes").select("*, recipe_ingredients(name)").eq("archived", false).order("title"),
    supabase.from("recipe_stats").select("*"),
  ]);
  const byId = new Map((stats ?? []).map((s) => [s.recipe_id as string, s as RecipeStats]));
  return (recipes ?? []).map(({ recipe_ingredients, ...r }) => ({
    ...(r as Recipe),
    stats: byId.get(r.id) ?? null,
    ingredientNames: (recipe_ingredients as { name: string }[]).map((i) => i.name),
  }));
}

export async function getRecipe(id: string) {
  const supabase = await createClient();
  const [{ data: recipe }, { data: ingredients }, { data: stats }, lastChange] = await Promise.all([
    supabase.from("recipes").select("*").eq("id", id).maybeSingle(),
    supabase.from("recipe_ingredients").select("*").eq("recipe_id", id).order("position"),
    supabase.from("recipe_stats").select("*").eq("recipe_id", id).maybeSingle(),
    // The history table may not exist yet right after a deploy; the page works without it.
    latestVersion(supabase, id).catch(() => null),
  ]);
  if (!recipe) return null;
  return {
    recipe: recipe as Recipe,
    ingredients: (ingredients ?? []) as Ingredient[],
    stats: (stats as RecipeStats | null) ?? null,
    lastChange,
  };
}

/** The dinner this recipe is on a day, when it is the one planned. */
export async function plannedDinner(recipeId: string, date: string) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("meal_plan_entries")
    .select("id, date, adults, children, extra_portions, extra_use, plan:meal_plans(status), sides:meal_plan_sides(recipe:recipes(id, title))")
    .eq("recipe_id", recipeId)
    .eq("date", date)
    .limit(1)
    .maybeSingle();
  if (!data) return null;
  const e = data as unknown as { id: string; date: string; adults: number; children: number; extra_portions: number; extra_use: ExtraUse | null; plan: { status: string } | null; sides: { recipe: { id: string; title: string } }[] };
  return {
    id: e.id,
    date: e.date,
    adults: e.adults,
    children: e.children,
    extraUse: Number(e.extra_portions) > 0 ? e.extra_use : null,
    ordered: e.plan?.status === "shopped",
    sides: e.sides.map((s) => s.recipe),
  };
}
export type PlannedDinner = NonNullable<Awaited<ReturnType<typeof plannedDinner>>>;
