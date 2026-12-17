"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { mondayOf, todayInOslo } from "@/lib/dates";
import { ImportFailed, importRecipe } from "@/lib/recipes/import-server";
import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import { categorize } from "@/lib/shopping/categorize";
import Anthropic from "@anthropic-ai/sdk";
import { createAdminClient } from "@/lib/supabase/admin";
import { proposeMenu } from "@/lib/ai/menu";
import { AiUnavailable } from "@/lib/ai/run";
import { eveningEvents } from "@/lib/calendar/server";
import { refreshMenusUsingRecipe, syncMenuToList } from "@/lib/shopping/server";
import { restoreRecipeVersion } from "@/lib/recipes/versions";

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

async function logActivity(action: string, entity: string, entityId: string, details: object = {}) {
  const profile = await requireProfile();
  const supabase = await createClient();
  await supabase.from("activity_log").insert({
    household_id: profile.household_id,
    user_id: profile.id,
    source: "app",
    action,
    entity,
    entity_id: entityId,
    details,
  });
}

/** "Vi lagde denne": log a meal with an optional rating. */
export async function logMeal(recipeId: string, rating: number | null, comment: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.from("meals").insert({
    recipe_id: recipeId,
    rating: rating && rating >= 1 && rating <= 5 ? rating : null,
    comment: comment.trim() || null,
  });
  if (error) return { ok: false, error: "Kunne ikke lagre. Prøv igjen." };
  // Once made, it no longer needs priority for next week.
  await supabase.from("recipes").update({ priority: "none" }).eq("id", recipeId);
  await logActivity("logged_meal", "recipe", recipeId, { rating });
  revalidatePath("/mat", "layout");
  return { ok: true, message: "Lagret i historikken" };
}

export async function setPriority(recipeId: string, nextWeek: boolean): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase
    .from("recipes")
    .update({ priority: nextWeek ? "next_week" : "none" })
    .eq("id", recipeId);
  if (error) return { ok: false, error: "Kunne ikke lagre. Prøv igjen." };
  revalidatePath("/mat", "layout");
  return { ok: true, message: nextWeek ? "Prioriteres i neste ukesmeny" : "Ikke lenger prioritert" };
}

/** "Angre endringen": puts the recipe back as it was before the latest change (the undo is saved in the history too). */
export async function undoRecipeChange(versionId: string): Promise<ActionResult> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const res = await restoreRecipeVersion(supabase, versionId, {
    householdId: profile.household_id,
    author: profile.display_name.split(" ")[0] || "Appen",
    source: "app",
  });
  if (!res) return { ok: false, error: "Kunne ikke angre. Prøv igjen." };
  await logActivity("restored_recipe", "recipe", res.recipeId, { version_id: versionId });
  if (await refreshMenusUsingRecipe(supabase, res.recipeId, mondayOf(todayInOslo())).catch(() => false)) revalidatePath("/handleliste");
  revalidatePath("/mat", "layout");
  return { ok: true, message: "Endringen er angret" };
}

/** Puts a recipe on a given day; creates the week's menu if it does not exist. */
export async function addToMenu(recipeId: string, date: string): Promise<ActionResult> {
  await requireProfile();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "Ugyldig dato." };
  const supabase = await createClient();
  const weekStart = mondayOf(date);

  const { data: plan, error: planError } = await supabase
    .from("meal_plans")
    .upsert({ week_start: weekStart }, { onConflict: "household_id,week_start", ignoreDuplicates: false })
    .select("id")
    .single();
  if (planError || !plan) return { ok: false, error: "Kunne ikke lage ukesmeny." };

  // One dinner per day: replace whatever was there.
  await supabase.from("meal_plan_entries").delete().eq("plan_id", plan.id).eq("date", date);
  const { error } = await supabase.from("meal_plan_entries").insert({ plan_id: plan.id, date, recipe_id: recipeId });
  if (error) return { ok: false, error: "Kunne ikke legge til." };
  revalidatePath("/mat", "layout");
  return { ok: true, message: "Lagt i ukesmenyen" };
}

export async function removeMenuEntry(entryId: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { data: entry } = await supabase.from("meal_plan_entries").select("plan_id, plan:meal_plans(status)").eq("id", entryId).maybeSingle();
  await supabase.from("meal_plan_entries").delete().eq("id", entryId);
  // An approved menu has put its ingredients on the list: take this dinner's off again.
  const status = (entry?.plan as unknown as { status: string } | null)?.status;
  if (entry && status && status !== "draft") await syncMenuToList(supabase, entry.plan_id as string);
  revalidatePath("/mat", "layout");
  revalidatePath("/handleliste");
  return { ok: true };
}

export async function approveMenu(planId: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.from("meal_plans").update({ status: "approved" }).eq("id", planId);
  if (error) return { ok: false, error: "Kunne ikke godkjenne." };
  await logActivity("approved_menu", "meal_plan", planId);
  // Approved menu → shopping list straight away.
  const synced = await syncMenuToList(supabase, planId);
  revalidatePath("/mat", "layout");
  revalidatePath("/handleliste");
  if ("error" in synced) return { ok: true, message: `Ukesmenyen er godkjent, men handlelisten feilet: ${synced.error}` };
  return { ok: true, message: `Godkjent. ${synced.added} varer er lagt på handlelisten.` };
}

/** "Lag forslag med Claude": a menu proposal for the given week, saved as a draft. */
export async function proposeMenuWithAi(weekStart: string, wishes: string): Promise<ActionResult> {
  const profile = await requireProfile();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return { ok: false, error: "Ugyldig uke." };
  try {
    const admin = createAdminClient();
    const calendar = await eveningEvents(admin, profile.household_id, weekStart);
    await proposeMenu(admin, { householdId: profile.household_id, userId: profile.id }, mondayOf(weekStart), wishes, calendar);
  } catch (err) {
    if (err instanceof AiUnavailable) return { ok: false, error: err.message };
    if (err instanceof Anthropic.APIError) return { ok: false, error: "Claude svarte ikke. Prøv igjen om litt." };
    if (err instanceof Error && err.message) return { ok: false, error: err.message };
    throw err;
  }
  revalidatePath("/mat", "layout");
  return { ok: true, message: "Forslaget er klart. Se over og godkjenn." };
}

async function insertRecipe(data: {
  title: string;
  description?: string | null;
  source_url?: string | null;
  source_name?: string | null;
  image_url?: string | null;
  base_servings?: number;
  total_minutes?: number | null;
  active_minutes?: number | null;
  difficulty?: string | null;
  steps: string[];
  ingredients: { name: string; quantity: number | null; unit: string | null; category: string }[];
}) {
  const supabase = await createClient();
  const { ingredients, ...recipe } = data;
  const { data: row, error } = await supabase.from("recipes").insert(recipe).select("id").single();
  if (error || !row) return null;
  if (ingredients.length) {
    await supabase
      .from("recipe_ingredients")
      .insert(ingredients.map((i, position) => ({ ...i, recipe_id: row.id, position })));
  }
  await logActivity("created_recipe", "recipe", row.id, { source_url: data.source_url ?? null });
  return row.id as string;
}

export async function importRecipeFromUrl(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const profile = await requireProfile();
  const url = String(form.get("url") ?? "").trim();
  let id: string;
  try {
    ({ id } = await importRecipe(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, url));
  } catch (err) {
    if (err instanceof ImportFailed || err instanceof AiUnavailable) return { ok: false, error: err.message };
    if (err instanceof Anthropic.APIError) return { ok: false, error: "Claude svarte ikke. Prøv igjen om litt." };
    throw err;
  }
  revalidatePath("/mat", "layout");
  redirect(`/mat/oppskrifter/${id}`);
}

export async function createRecipeManually(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  await requireProfile();
  const title = String(form.get("title") ?? "").trim();
  if (!title) return { ok: false, error: "Oppskriften trenger et navn." };
  const ingredients = String(form.get("ingredients") ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const p = parseIngredientLine(line);
      return { ...p, category: categorize(p.name) };
    });
  const steps = String(form.get("steps") ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const minutes = Number(form.get("total_minutes"));
  const active = Number(form.get("active_minutes"));
  const difficulty = String(form.get("difficulty") ?? "");
  const id = await insertRecipe({
    title,
    description: String(form.get("description") ?? "").trim() || null,
    total_minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : null,
    active_minutes: Number.isFinite(active) && active > 0 ? active : null,
    difficulty: ["enkel", "middels", "krevende"].includes(difficulty) ? difficulty : null,
    steps,
    ingredients,
  });
  if (!id) return { ok: false, error: "Kunne ikke lagre oppskriften." };
  redirect(`/mat/oppskrifter/${id}`);
}

export async function archiveRecipe(recipeId: string) {
  await requireProfile();
  const supabase = await createClient();
  await supabase.from("recipes").update({ archived: true }).eq("id", recipeId);
  revalidatePath("/mat", "layout");
  redirect("/mat/oppskrifter#fjernet");
}

/** Brings back a recipe that was removed. */
export async function restoreRecipe(recipeId: string) {
  await requireProfile();
  const supabase = await createClient();
  await supabase.from("recipes").update({ archived: false }).eq("id", recipeId);
  revalidatePath("/mat", "layout");
}
