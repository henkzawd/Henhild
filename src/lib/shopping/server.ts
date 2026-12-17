import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildShoppingFromMenu, type MenuEntryInput, type MenuIngredient } from "./from-menu";

/** The household's main list (first one). Creates it if the household has none. */
export async function mainListId(supabase: SupabaseClient, householdId?: string): Promise<string | null> {
  let query = supabase.from("shopping_lists").select("id").eq("archived", false);
  // The server client (Claude connector) sees every household, so it must say which.
  if (householdId) query = query.eq("household_id", householdId);
  const { data } = await query
    .order("position")
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (data) return data.id;
  const { data: created } = await supabase
    .from("shopping_lists")
    .insert({ name: "Handleliste", ...(householdId ? { household_id: householdId } : {}) })
    .select("id")
    .single();
  return created?.id ?? null;
}

type PlanRow = {
  id: string;
  entries: {
    adults: number;
    children: number;
    include_optional: boolean;
    chosen_alternatives: Record<string, number> | null;
    recipe: { title: string; base_servings: number; ingredients: MenuIngredient[] } | null;
  }[];
};

/**
 * Replaces the not-yet-bought items that came from this menu with a fresh, merged list.
 * Safe to run again after the menu changes.
 */
export async function syncMenuToList(
  supabase: SupabaseClient,
  planId: string,
  source: "menu" | "claude" = "menu",
  householdId?: string,
): Promise<{ added: number } | { error: string }> {
  const { data, error } = await supabase
    .from("meal_plans")
    .select(
      "id, entries:meal_plan_entries(adults, children, include_optional, chosen_alternatives, recipe:recipes(title, base_servings, ingredients:recipe_ingredients(id, name, quantity, unit, category, optional, note, alternatives)))",
    )
    .eq("id", planId)
    .single();
  if (error || !data) return { error: "Fant ikke ukesmenyen." };
  const plan = data as unknown as PlanRow;

  const entries: MenuEntryInput[] = plan.entries
    .filter((e) => e.recipe)
    .map((e) => ({
      recipeTitle: e.recipe!.title,
      baseServings: Number(e.recipe!.base_servings),
      adults: e.adults,
      children: e.children,
      includeOptional: e.include_optional,
      chosenAlternatives: e.chosen_alternatives ?? {},
      ingredients: e.recipe!.ingredients.map((i) => ({ ...i, quantity: i.quantity === null ? null : Number(i.quantity) })),
    }));

  const listId = await mainListId(supabase, householdId);
  if (!listId) return { error: "Fant ingen handleliste." };

  await supabase.from("shopping_items").delete().eq("meal_plan_id", planId).eq("checked", false);
  const drafts = buildShoppingFromMenu(entries);
  if (drafts.length) {
    const { error: insertError } = await supabase
      .from("shopping_items")
      .insert(
        drafts.map((d) => ({
          ...d,
          list_id: listId,
          meal_plan_id: planId,
          source,
          ...(householdId ? { household_id: householdId } : {}),
        })),
      );
    if (insertError) return { error: "Kunne ikke lage handlelisten." };
  }
  return { added: drafts.filter((d) => !d.optional).length };
}

/**
 * After a recipe changes: approved menus from this week on that use it get their shopping list made again.
 * Returns whether any list was touched.
 */
export async function refreshMenusUsingRecipe(
  supabase: SupabaseClient,
  recipeId: string,
  fromDate: string,
  source: "menu" | "claude" = "menu",
  householdId?: string,
) {
  let query = supabase.from("meal_plan_entries").select("plan_id, plan:meal_plans(status)").eq("recipe_id", recipeId).gte("date", fromDate);
  if (householdId) query = query.eq("household_id", householdId);
  const { data } = await query;
  const plans = new Set(
    ((data ?? []) as unknown as { plan_id: string; plan: { status: string } | null }[])
      .filter((e) => e.plan?.status === "approved")
      .map((e) => e.plan_id),
  );
  for (const planId of plans) await syncMenuToList(supabase, planId, source, householdId);
  return plans.size > 0;
}

/**
 * From the purchase log: autocomplete (everything bought the last year, most frequent first)
 * and "Legg til igjen" (bought the last 30 days, most frequent first).
 */
export async function purchaseSuggestions(supabase: SupabaseClient) {
  const now = Date.now();
  const { data: log } = await supabase
    .from("purchase_log")
    .select("name, category, purchased_at")
    .gte("purchased_at", new Date(now - 365 * 86_400_000).toISOString())
    .order("purchased_at", { ascending: false })
    .limit(2000);
  const monthAgo = now - 30 * 86_400_000;
  const all = new Map<string, { name: string; category: string; count: number; recent: number }>();
  for (const row of log ?? []) {
    const key = row.name.toLowerCase();
    const entry = all.get(key) ?? { name: row.name, category: row.category, count: 0, recent: 0 };
    entry.count += 1;
    if (new Date(row.purchased_at).getTime() >= monthAgo) entry.recent += 1;
    all.set(key, entry);
  }
  const values = [...all.values()];
  return {
    suggestions: values.sort((a, b) => b.count - a.count).map(({ name, category }) => ({ name, category })),
    again: values
      .filter((e) => e.recent > 0)
      .sort((a, b) => b.recent - a.recent)
      .slice(0, 16)
      .map(({ name, category }) => ({ name, category })),
  };
}
