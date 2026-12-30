import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, todayInOslo } from "@/lib/dates";
import { categorize } from "./categorize";
import { missingForDinner, withoutBought } from "./bought";
import { fixedIsDue, withFixed, type FixedStaple } from "./fixed";
import { buildShoppingFromMenu, type MenuEntryInput, type MenuIngredient, type ShoppingDraft } from "./from-menu";
import { normalizeName } from "./running-low";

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
  household_id: string;
  entries: {
    id: string;
    title: string | null;
    adults: number;
    children: number;
    extra_portions: number;
    items: string[] | null;
    include_optional: boolean;
    chosen_alternatives: Record<string, number> | null;
    recipe: { title: string; base_servings: number; ingredients: MenuIngredient[] } | null;
    sides: PlannedSide[];
  }[];
};

export type PlannedSide = { recipe: { title: string; base_servings: number; ingredients: MenuIngredient[] } };

/** Side dishes and desserts with a dinner, for those who eat that evening (a big batch is only of the dinner itself). */
export function sideInputs(e: { adults: number; children: number; sides?: PlannedSide[] }): MenuEntryInput[] {
  return (e.sides ?? []).map(({ recipe }) => ({
    recipeTitle: recipe.title,
    baseServings: Number(recipe.base_servings),
    adults: e.adults,
    children: e.children,
    includeOptional: false,
    chosenAlternatives: {},
    ingredients: recipe.ingredients.map((i) => ({ ...i, quantity: i.quantity === null ? null : Number(i.quantity) })),
  }));
}

/** A week's dinners, ready for buildShoppingFromMenu. */
export async function planForShopping(supabase: SupabaseClient, planId: string) {
  const { data } = await supabase
    .from("meal_plans")
    .select(
      "id, household_id, entries:meal_plan_entries(id, title, adults, children, extra_portions, items, include_optional, chosen_alternatives, recipe:recipes(title, base_servings, ingredients:recipe_ingredients(id, name, quantity, unit, category, optional, note, alternatives)), sides:meal_plan_sides(recipe:recipes(title, base_servings, ingredients:recipe_ingredients(id, name, quantity, unit, category, optional, note, alternatives))))",
    )
    .eq("id", planId)
    .maybeSingle();
  if (!data) return null;
  const plan = data as unknown as PlanRow;
  const dinners: (MenuEntryInput & { id: string })[] = plan.entries
    .filter((e) => e.recipe || e.items?.length)
    .map((e) => ({
      id: e.id,
      recipeTitle: e.recipe?.title ?? e.title ?? "middag",
      baseServings: Number(e.recipe?.base_servings ?? 0),
      adults: e.adults,
      children: e.children,
      extraPortions: Number(e.extra_portions ?? 0),
      includeOptional: e.include_optional,
      chosenAlternatives: e.chosen_alternatives ?? {},
      ingredients: (e.recipe?.ingredients ?? []).map((i) => ({ ...i, quantity: i.quantity === null ? null : Number(i.quantity) })),
      items: e.recipe ? [] : (e.items ?? []),
    }));
  // Under the dinner's own id, so what the dinner needs includes what stands beside it.
  const entries = [...dinners, ...plan.entries.flatMap((e) => sideInputs(e).map((s) => ({ ...s, id: e.id })))];
  return { householdId: plan.household_id, entries };
}

/** Fixed items ("Faste varer") that are due for the coming order. */
export async function dueFixedStaples(supabase: SupabaseClient, householdId: string, today = todayInOslo()): Promise<FixedStaple[]> {
  const { data } = await supabase
    .from("staples")
    .select("name, quantity, unit, interval_days")
    .eq("household_id", householdId)
    .eq("fixed", true)
    .eq("buy_where", "liste");
  const fixed = ((data ?? []) as FixedStaple[]).map((f) => ({ ...f, quantity: f.quantity === null ? null : Number(f.quantity) }));
  if (!fixed.some((f) => (f.interval_days ?? 7) > 7)) return fixed;
  const { data: log } = await supabase
    .from("purchase_log")
    .select("name, purchased_at")
    .eq("household_id", householdId)
    .gte("purchased_at", `${addDays(today, -60)}T00:00:00Z`)
    .order("purchased_at", { ascending: false })
    .limit(2000);
  const last = new Map<string, string>();
  for (const r of log ?? []) {
    const key = normalizeName(r.name as string);
    if (!last.has(key)) last.set(key, todayInOslo(new Date(r.purchased_at as string)));
  }
  return fixed.filter((f) => fixedIsDue(f, last.get(normalizeName(f.name)) ?? null, today));
}

const fixedDraft = (f: FixedStaple): ShoppingDraft => ({
  name: f.name,
  quantity: f.quantity,
  unit: f.unit,
  category: categorize(f.name),
  optional: false,
  alternatives: null,
  note: "Fast vare",
});

/** What is bought for a menu already. Null when it can't be read. */
async function boughtForMenu(supabase: SupabaseClient, planId: string, open: { id: string }[]) {
  const { data, error } = await supabase.from("purchase_log").select("item_id, name, quantity, unit").eq("meal_plan_id", planId).limit(1000);
  if (error) return null;
  return ((data ?? []) as { item_id: string | null; name: string; quantity: number | null; unit: string | null }[])
    .filter((p) => !open.some((i) => i.id === p.item_id)) // unticked again
    .map((p) => ({ ...p, quantity: p.quantity === null ? null : Number(p.quantity) }));
}

/**
 * A dinner changed after the week was ordered: puts what it needs beyond the order on the list. Returns the names,
 * or null if it couldn't be saved.
 */
export async function addMissingForDinner(supabase: SupabaseClient, householdId: string, planId: string, entryId: string): Promise<string[] | null> {
  const [plan, listId] = await Promise.all([planForShopping(supabase, planId), mainListId(supabase, householdId)]);
  if (!plan || plan.householdId !== householdId || !listId) return null;
  const { data: rows } = await supabase
    .from("shopping_items")
    .select("id, name, quantity, unit")
    .eq("list_id", listId)
    .eq("checked", false)
    .eq("optional", false)
    .or(`meal_plan_id.eq.${planId},meal_plan_id.is.null`);
  const open = ((rows ?? []) as { id: string; name: string; quantity: number | null; unit: string | null }[]).map((i) => ({ ...i, quantity: i.quantity === null ? null : Number(i.quantity) }));
  const bought = await boughtForMenu(supabase, planId, open);
  if (!bought) return null;
  const lines = missingForDinner(plan.entries, entryId, [...bought, ...open]);
  if (!lines.length) return [];
  const { error } = await supabase
    .from("shopping_items")
    .insert(lines.map((l) => ({ ...l, list_id: listId, household_id: householdId, meal_plan_id: planId, source: "menu" })));
  return error ? null : lines.map((l) => l.name);
}

/**
 * Replaces the not-yet-bought items that came from this menu with a fresh, merged list.
 * Safe to run again after the menu changes. With addFixed (when the menu is approved) the fixed items that are
 * due come along; later runs only keep those still on the list, so one that was removed stays removed.
 */
export async function syncMenuToList(
  supabase: SupabaseClient,
  planId: string,
  source: "menu" | "claude" = "menu",
  householdId?: string,
  options: { addFixed?: boolean } = {},
): Promise<{ added: number; fixed: number } | { error: string }> {
  const plan = await planForShopping(supabase, planId);
  if (!plan || (householdId && plan.householdId !== householdId)) return { error: "Fant ikke ukesmenyen." };
  const listId = await mainListId(supabase, plan.householdId);
  if (!listId) return { error: "Fant ingen handleliste." };

  const { data: openRows, error: openError } = await supabase
    .from("shopping_items")
    .select("id, name, quantity, unit, fixed, meal_plan_id, source, optional")
    .eq("list_id", listId)
    .eq("checked", false);
  if (openError) return { error: "Kunne ikke lage handlelisten." };
  const open = (openRows ?? []) as { id: string; name: string; quantity: number | null; unit: string | null; fixed: boolean; meal_plan_id: string | null; source: string; optional: boolean }[];
  const names = (rows: { name: string }[]) => new Set(rows.map((r) => normalizeName(r.name)));

  let fixed: FixedStaple[];
  if (options.addFixed) {
    // Already on the list by hand (or from another week): not added twice.
    const have = names(open.filter((i) => i.meal_plan_id !== planId && !i.optional));
    fixed = (await dueFixedStaples(supabase, plan.householdId)).filter((f) => !have.has(normalizeName(f.name)));
  } else {
    const kept = open.filter((i) => i.fixed && i.meal_plan_id === planId);
    const { data: staples } = kept.length
      ? await supabase.from("staples").select("name, quantity, unit, interval_days").eq("household_id", plan.householdId).eq("fixed", true)
      : { data: [] };
    fixed = kept.map((i) => {
      const staple = ((staples ?? []) as FixedStaple[]).find((s) => normalizeName(s.name) === normalizeName(i.name));
      // A line of its own keeps the amount they may have changed; a merged one is worked out again.
      const base = i.source === "app" || !staple ? i : staple;
      return { name: i.name, quantity: base.quantity === null ? null : Number(base.quantity), unit: base.unit, interval_days: null };
    });
  }

  // Anything already bought for this menu stays bought, also when the basket has been emptied since.
  const bought = await boughtForMenu(supabase, planId, open);
  if (!bought) return { error: "Kunne ikke lage handlelisten." };
  const drafts = withoutBought(
    withFixed(buildShoppingFromMenu(plan.entries), fixed, fixedDraft),
    bought,
  );
  // One step in the database: the list is either the new one or untouched, never empty in between.
  const { error: saveError } = await supabase.rpc("replace_menu_items", {
    p_plan_id: planId,
    p_list_id: listId,
    // Fixed items of their own count as ordinary buys, so the app keeps learning their rhythm.
    p_items: drafts.map((d) => ({ ...d, source: d.fixed && d.note === "Fast vare" ? "app" : source })),
  });
  if (saveError) {
    console.error("Could not update the list from the menu", saveError.message);
    return { error: "Kunne ikke lage handlelisten." };
  }
  return { added: drafts.filter((d) => !d.optional).length, fixed: fixed.length };
}

/** A week without a menu: just the fixed items. */
export async function addFixedWithoutMenu(supabase: SupabaseClient, householdId: string) {
  const listId = await mainListId(supabase, householdId);
  if (!listId) return 0;
  const { data: open } = await supabase.from("shopping_items").select("name").eq("list_id", listId).eq("checked", false).eq("optional", false);
  const have = new Set((open ?? []).map((i) => normalizeName(i.name as string)));
  const fixed = (await dueFixedStaples(supabase, householdId)).filter((f) => !have.has(normalizeName(f.name)));
  if (fixed.length) {
    await supabase
      .from("shopping_items")
      .insert(fixed.map((f) => ({ ...fixedDraft(f), fixed: true, list_id: listId, household_id: householdId, source: "app" })));
  }
  return fixed.length;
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
  let beside = supabase
    .from("meal_plan_sides")
    .select("entry:meal_plan_entries!inner(plan_id, date, plan:meal_plans(status))")
    .eq("recipe_id", recipeId)
    .gte("entry.date", fromDate);
  if (householdId) beside = beside.eq("household_id", householdId);
  const [{ data }, { data: sides }] = await Promise.all([query, beside]);
  type Used = { plan_id: string; plan: { status: string } | null };
  const plans = new Set(
    [...((data ?? []) as unknown as Used[]), ...((sides ?? []) as unknown as { entry: Used }[]).map((s) => s.entry)]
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
