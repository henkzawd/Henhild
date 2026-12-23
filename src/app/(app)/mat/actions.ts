"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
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
import { foodSettings } from "@/lib/shopping/prices-server";
import { againstDiet } from "@/lib/ai/diet";
import { hasAnthropicKey } from "@/lib/ai/config";
import { EXTRA_USES, itemsForSimple } from "@/lib/menu/leftovers";
import { followMenu, inVariedThrees, rankAlternatives, removeEntry, replaceEntry, setBatch } from "@/lib/menu/server";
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
  must(await supabase.from("recipes").update({ priority: "none" }).eq("id", recipeId));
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
  const profile = await requireProfile();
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
  const ctx = { admin: createAdminClient(), householdId: profile.household_id };
  const [{ data: recipe }, { data: before }] = await Promise.all([
    supabase.from("recipes").select("id, title, tags").eq("id", recipeId).maybeSingle(),
    supabase.from("meal_plan_entries").select("id").eq("plan_id", plan.id).eq("date", date).maybeSingle(),
  ]);
  if (!recipe) return { ok: false, error: "Fant ikke oppskriften." };
  let notes: string[] = [];
  if (before) {
    const res = await replaceEntry(ctx, before.id as string, { recipe });
    if (!res) return { ok: false, error: "Kunne ikke legge til." };
    notes = res.notes;
  } else {
    const { error } = await supabase.from("meal_plan_entries").insert({ plan_id: plan.id, date, recipe_id: recipeId });
    if (error) return { ok: false, error: "Kunne ikke legge til." };
  }
  return afterMenuChange(ctx, plan.id as string, "Lagt i ukesmenyen.", notes);
}

/** The list follows an approved menu; an ordered week can't be changed on Oda from here, so say so. */
async function afterMenuChange(ctx: { admin: ReturnType<typeof createAdminClient>; householdId: string }, planId: string, message: string, notes: string[]): Promise<ActionResult> {
  const list = await followMenu(ctx, [planId]);
  revalidatePath("/", "layout");
  const tail = list.ordered ? ["Uka er alt bestilt, så legg det som mangler på handlelisten selv."] : [];
  return { ok: true, message: [message, ...notes, ...tail].filter(Boolean).join(" ") };
}

export type Alternative = { id: string; title: string; minutes: number | null; rating: number | null };

/** Dinners that would suit this day, best first: three to choose from, and more to flip through. */
export async function dinnerAlternatives(date: string): Promise<Alternative[]> {
  const profile = await requireProfile();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  const admin = createAdminClient();
  const { data: plan } = await admin
    .from("meal_plans")
    .select("id, entries:meal_plan_entries(date, recipe_id, extra_portions)")
    .eq("household_id", profile.household_id)
    .eq("week_start", mondayOf(date))
    .maybeSingle();
  const entry = ((plan?.entries ?? []) as { date: string; recipe_id: string | null; extra_portions: number }[]).find((e) => e.date === date);
  let ranked = await rankAlternatives(admin, profile.household_id, {
    plan_id: (plan?.id as string | undefined) ?? "",
    date,
    recipe_id: entry?.recipe_id ?? null,
    extra_portions: Number(entry?.extra_portions ?? 0),
  });
  const { diet } = await foodSettings(admin, profile.household_id);
  if (diet && hasAnthropicKey()) {
    const top = ranked.slice(0, 14);
    const bad = await againstDiet(admin, { householdId: profile.household_id, userId: profile.id }, top, diet);
    ranked = top.filter((r) => !bad.has(r.id));
  }
  return inVariedThrees(ranked).map(({ id, title, minutes, rating }) => ({ id, title, minutes, rating }));
}

/** Puts something else on one day; the rest of the menu stays. */
export async function setDinner(date: string, choice: { recipeId: string } | { title: string }): Promise<ActionResult> {
  const profile = await requireProfile();
  if ("recipeId" in choice) return addToMenu(choice.recipeId, date);
  const title = choice.title.trim().slice(0, 120);
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "Skriv hva dere skal ha." };
  const supabase = await createClient();
  const { data: plan } = await supabase.from("meal_plans").upsert({ week_start: mondayOf(date) }, { onConflict: "household_id,week_start" }).select("id").single();
  if (!plan) return { ok: false, error: "Kunne ikke lage ukesmeny." };
  const ctx = { admin: createAdminClient(), householdId: profile.household_id };
  const { data: before } = await supabase.from("meal_plan_entries").select("id").eq("plan_id", plan.id).eq("date", date).maybeSingle();
  let notes: string[] = [];
  if (before) notes = (await replaceEntry(ctx, before.id as string, { title }))?.notes ?? [];
  else must(await supabase.from("meal_plan_entries").insert({ plan_id: plan.id, date, title, items: itemsForSimple(title) }));
  return afterMenuChange(ctx, plan.id as string, `${title} er satt opp.`, notes);
}

/** How many eat, on one or more days. */
export async function setPeople(entryIds: string[], adults: number, children: number): Promise<ActionResult> {
  const profile = await requireProfile();
  const ok = (n: number) => Number.isInteger(n) && n >= 0 && n <= 30;
  if (!ok(adults) || !ok(children) || adults + children < 1 || !entryIds.length) return { ok: false, error: "Velg minst én person og én dag." };
  const ctx = { admin: createAdminClient(), householdId: profile.household_id };
  const { data } = await ctx.admin
    .from("meal_plan_entries")
    .update({ adults, children })
    .in("id", entryIds.slice(0, 14))
    .eq("household_id", profile.household_id)
    .select("plan_id");
  if (!data?.length) return { ok: false, error: "Fant ikke middagen." };
  return afterMenuChange(ctx, data[0].plan_id as string, "Antallet er endret.", []);
}

/** «Stor porsjon», and what the rest becomes. */
export async function setBigBatch(entryId: string, use: "middag" | "matpakke" | "fryser" | null): Promise<ActionResult> {
  const profile = await requireProfile();
  if (use !== null && !EXTRA_USES.includes(use)) return { ok: false, error: "Ukjent valg." };
  const ctx = { admin: createAdminClient(), householdId: profile.household_id };
  const res = await setBatch(ctx, entryId, use);
  if (!res) return { ok: false, error: "Fant ikke middagen." };
  return afterMenuChange(ctx, res.planId, "", res.notes);
}

export async function removeMenuEntry(entryId: string): Promise<ActionResult> {
  const profile = await requireProfile();
  const ctx = { admin: createAdminClient(), householdId: profile.household_id };
  const res = await removeEntry(ctx, entryId);
  if (!res) return { ok: false, error: "Fant ikke middagen." };
  return afterMenuChange(ctx, res.planId, "Fjernet.", res.notes);
}

/** Approved menu → shopping list straight away, with the fixed items that are due. */
export async function approveMenu(planId: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  // Only a draft: a second tap (or the other phone) must not add the fixed items again.
  const { data: approved, error } = await supabase.from("meal_plans").update({ status: "approved" }).eq("id", planId).eq("status", "draft").select("id");
  if (error) return { ok: false, error: "Kunne ikke godkjenne." };
  if (approved.length) {
    await logActivity("approved_menu", "meal_plan", planId);
    const synced = await syncMenuToList(supabase, planId, "menu", undefined, { addFixed: true });
    if ("error" in synced) return { ok: false, error: `Ukesmenyen er godkjent, men handlelisten feilet: ${synced.error}` };
  }
  revalidatePath("/", "layout");
  return { ok: true };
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
    must(await supabase.from("recipe_ingredients").insert(ingredients.map((i, position) => ({ ...i, recipe_id: row.id, position }))));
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
  must(await supabase.from("recipes").update({ archived: true }).eq("id", recipeId));
  revalidatePath("/mat", "layout");
  redirect("/mat/oppskrifter#fjernet");
}

/** Brings back a recipe that was removed. */
export async function restoreRecipe(recipeId: string) {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("recipes").update({ archived: false }).eq("id", recipeId));
  revalidatePath("/mat", "layout");
}
