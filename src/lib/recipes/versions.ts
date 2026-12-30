import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Recipe history: every change saves the previous version first (see update_recipe_with_history in the
 * database), so a change can be undone by saving that version back.
 */

export type RecipeVersion = {
  id: string;
  recipe_id: string;
  household_id: string;
  snapshot: Record<string, unknown> & { ingredients?: Record<string, unknown>[] };
  change_note: string | null;
  author: string;
  source: "app" | "claude";
  created_at: string;
};

export type SaveRecipeChange = {
  recipeId: string;
  householdId: string;
  changes: Record<string, unknown>;
  ingredients: Record<string, unknown>[] | null;
  note: string;
  author: string;
  source: "app" | "claude";
};

/** Saves the current version to the history and applies the change, all or nothing. Returns the version id. */
export async function saveRecipeChange(supabase: SupabaseClient, c: SaveRecipeChange): Promise<string | null> {
  const { data, error } = await supabase.rpc("update_recipe_with_history", {
    p_recipe_id: c.recipeId,
    p_household_id: c.householdId,
    p_changes: c.changes,
    p_ingredients: c.ingredients,
    p_note: c.note,
    p_author: c.author,
    p_source: c.source,
  });
  if (error) {
    console.error("Saving recipe change failed", error);
    return null;
  }
  return (data as string | null) ?? null;
}

/** The newest change to a recipe: when, by whom and the change note. */
export async function latestVersion(supabase: SupabaseClient, recipeId: string) {
  const { data } = await supabase
    .from("recipe_versions")
    .select("id, created_at, author, source, change_note")
    .eq("recipe_id", recipeId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as Pick<RecipeVersion, "id" | "created_at" | "author" | "source" | "change_note"> | null) ?? null;
}

const RESTORED_COLUMNS = [
  "title",
  "description",
  "total_minutes",
  "active_minutes",
  "difficulty",
  "meals",
  "side_kinds",
  "goes_with",
  "base_servings",
  "servings_adults",
  "servings_children",
  "steps",
  "tags",
  "source_url",
  "source_name",
];
const INGREDIENT_KEYS = ["name", "quantity", "unit", "category", "optional", "note", "alternatives"];

/** What to save to put a recipe back as it was in a version. */
export function restoreChange(version: Pick<RecipeVersion, "snapshot" | "change_note">) {
  const s = version.snapshot;
  const changes = Object.fromEntries(RESTORED_COLUMNS.filter((k) => k in s).map((k) => [k, s[k]]));
  const ingredients = Array.isArray(s.ingredients)
    ? s.ingredients.map((i) => Object.fromEntries(INGREDIENT_KEYS.filter((k) => k in i).map((k) => [k, i[k]])))
    : null;
  const note = version.change_note ? `Angret endringen «${version.change_note}»` : "Angret forrige endring";
  return { changes, ingredients, note: note.slice(0, 500) };
}

/** Puts the recipe back as it was before the given change. The undo is itself saved in the history. */
export async function restoreRecipeVersion(
  supabase: SupabaseClient,
  versionId: string,
  who: { householdId: string; author: string; source: "app" | "claude" },
) {
  const { data } = await supabase
    .from("recipe_versions")
    .select("id, recipe_id, household_id, snapshot, change_note")
    .eq("id", versionId)
    .eq("household_id", who.householdId)
    .maybeSingle();
  if (!data) return null;
  const version = data as RecipeVersion;
  const { changes, ingredients, note } = restoreChange(version);
  const id = await saveRecipeChange(supabase, {
    recipeId: version.recipe_id,
    householdId: who.householdId,
    changes,
    ingredients,
    note,
    author: who.author,
    source: who.source,
  });
  return id ? { recipeId: version.recipe_id } : null;
}
