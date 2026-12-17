import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { Ingredient, Recipe, RecipeStats } from "./types";
import { latestVersion } from "./versions";

export type RecipeListItem = Recipe & { stats: RecipeStats | null };

export async function listRecipes(): Promise<RecipeListItem[]> {
  const supabase = await createClient();
  const [{ data: recipes }, { data: stats }] = await Promise.all([
    supabase.from("recipes").select("*").eq("archived", false).order("title"),
    supabase.from("recipe_stats").select("*"),
  ]);
  const byId = new Map((stats ?? []).map((s) => [s.recipe_id as string, s as RecipeStats]));
  return (recipes ?? []).map((r) => ({ ...(r as Recipe), stats: byId.get(r.id) ?? null }));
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
