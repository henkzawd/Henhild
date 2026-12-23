import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dietConflicts } from "./groceries";

type Dish = { id: string; title: string; ingredients: string[] };

/** Changes when the recipe or the diet does, so the dish is checked again. */
export function dietHash(diet: string, dish: Dish) {
  const ingredients = [...new Set(dish.ingredients.map((i) => i.toLowerCase()))].sort();
  return createHash("sha256").update(JSON.stringify([diet.trim(), dish.title, ingredients])).digest("hex");
}

/**
 * Ids of the dishes that go against the family's diet. Claude is asked once per dish; the answer is kept until the
 * recipe or the diet changes.
 */
export async function againstDiet(admin: SupabaseClient, ctx: { householdId: string; userId: string }, dishes: Dish[], diet: string): Promise<Set<string>> {
  if (!dishes.length) return new Set();
  const { data } = await admin.from("recipe_diet_checks").select("recipe_id, check_hash, fits").eq("household_id", ctx.householdId).in("recipe_id", dishes.map((d) => d.id));
  const known = new Map((data ?? []).map((r) => [r.recipe_id as string, r as { check_hash: string; fits: boolean }]));
  const bad = new Set<string>();
  const ask: Dish[] = [];
  for (const d of dishes) {
    const k = known.get(d.id);
    if (!k || k.check_hash !== dietHash(diet, d)) ask.push(d);
    else if (!k.fits) bad.add(d.id);
  }
  if (!ask.length) return bad;
  let conflicts: Set<number>;
  try {
    conflicts = await dietConflicts(admin, ctx, ask, diet);
  } catch {
    return bad; // Claude is away: show the suggestions unchecked, and ask again next time.
  }
  ask.forEach((d, i) => conflicts.has(i) && bad.add(d.id));
  await admin.from("recipe_diet_checks").upsert(
    ask.map((d, i) => ({ recipe_id: d.id, household_id: ctx.householdId, check_hash: dietHash(diet, d), fits: !conflicts.has(i), checked_at: new Date().toISOString() })),
    { onConflict: "recipe_id" },
  );
  return bad;
}
