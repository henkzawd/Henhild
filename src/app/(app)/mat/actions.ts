"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { mondayOf } from "@/lib/dates";
import { extractRecipeFromHtml, isSafePublicUrl } from "@/lib/recipes/import";
import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import { categorize } from "@/lib/shopping/categorize";
import Anthropic from "@anthropic-ai/sdk";
import { createAdminClient } from "@/lib/supabase/admin";
import { proposeMenu } from "@/lib/ai/menu";
import { AiUnavailable } from "@/lib/ai/run";
import { recipeFromPhotos, type PhotoImage } from "@/lib/ai/recipe-photo";
import { eveningEvents } from "@/lib/calendar/server";
import { syncMenuToList } from "@/lib/shopping/server";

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
  await supabase.from("meal_plan_entries").delete().eq("id", entryId);
  revalidatePath("/mat", "layout");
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
  await requireProfile();
  const url = String(form.get("url") ?? "").trim();
  if (!isSafePublicUrl(url)) return { ok: false, error: "Lim inn en hel nettadresse som starter med https://" };

  let html: string;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; 3skift-recipe-import)", Accept: "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, error: `Siden svarte ikke (${res.status}).` };
    html = (await res.text()).slice(0, 3_000_000);
  } catch {
    return { ok: false, error: "Fikk ikke hentet siden. Sjekk lenken og prøv igjen." };
  }

  const recipe = extractRecipeFromHtml(html, url);
  if (!recipe) {
    return { ok: false, error: "Fant ingen oppskrift på siden. Du kan skrive den inn selv nedenfor." };
  }
  const id = await insertRecipe(recipe);
  if (!id) return { ok: false, error: "Kunne ikke lagre oppskriften." };
  redirect(`/mat/oppskrifter/${id}`);
}

/** "Fra bilde": Claude reads one or more photos of a recipe and saves it. */
export async function importRecipeFromPhotos(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const profile = await requireProfile();
  const files = form.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) return { ok: false, error: "Velg eller ta et bilde først." };
  if (files.length > 5) return { ok: false, error: "Maks 5 bilder om gangen." };
  const types = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  const images: PhotoImage[] = [];
  for (const f of files) {
    if (!types.includes(f.type)) return { ok: false, error: "Bildet må være JPG, PNG eller WebP." };
    if (f.size > 3_900_000) return { ok: false, error: "Bildet er for stort. Prøv igjen, eller velg færre bilder." };
    images.push({ data: Buffer.from(await f.arrayBuffer()).toString("base64"), mediaType: f.type as PhotoImage["mediaType"] });
  }

  let recipe: Awaited<ReturnType<typeof recipeFromPhotos>>;
  try {
    recipe = await recipeFromPhotos(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, images);
  } catch (err) {
    if (err instanceof AiUnavailable) return { ok: false, error: err.message };
    if (err instanceof Anthropic.APIError) return { ok: false, error: "Claude svarte ikke. Prøv igjen om litt." };
    throw err;
  }
  const id = await insertRecipe(recipe);
  if (!id) return { ok: false, error: "Kunne ikke lagre oppskriften." };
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
  redirect("/mat/oppskrifter");
}
