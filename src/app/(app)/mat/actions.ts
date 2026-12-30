"use server";

import { revalidatePath } from "next/cache";
import { redirect, RedirectType } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { formatDay, mondayOf, todayInOslo } from "@/lib/dates";
import { ImportFailed, importRecipe } from "@/lib/recipes/import-server";
import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import { categorize } from "@/lib/shopping/categorize";
import Anthropic from "@anthropic-ai/sdk";
import { createAdminClient } from "@/lib/supabase/admin";
import { proposeMenu } from "@/lib/ai/menu";
import { AiUnavailable } from "@/lib/ai/run";
import { eveningEvents } from "@/lib/calendar/server";
import { addMissingForDinner, planForShopping, refreshMenusUsingRecipe, syncMenuToList } from "@/lib/shopping/server";
import { foodSettings } from "@/lib/shopping/prices-server";
import { againstDiet } from "@/lib/ai/diet";
import { hasAnthropicKey } from "@/lib/ai/config";
import { EXTRA_USES, isBatchFriendly, itemsForSimple } from "@/lib/menu/leftovers";
import { dinnerSuggestions, entryById, followMenu, moveDinner, removeEntry, replaceEntry, setBatch, switchVersion } from "@/lib/menu/server";
import { MAX_SIDES, sideChoices, type SideChoices } from "@/lib/menu/sides";
import { groceries } from "@/lib/menu/rank";
import { classifyRecipe } from "@/lib/ai/classify";
import { proposeDishChange } from "@/lib/ai/dish";
import { isExtra, MEALS } from "@/lib/recipes/meals";
import { loadRecipe } from "@/lib/mcp/recipe-tools";
import { planRecipeEdit } from "@/lib/mcp/recipe-edit";
import { ToolError } from "@/lib/mcp/common";
import { dishDiff, DishChangeSchema, versionTitle, type DishChange, type DishDiff, type SaveAs } from "@/lib/recipes/dish-change";
import { scaleFactor } from "@/lib/recipes/servings";
import { ODA_FAVORITE_TAG } from "@/lib/recipes/types";
import { formToEdit, RecipeFormSchema, type RecipeForm } from "@/lib/recipes/edit-form";
import { restoreRecipeVersion, saveRecipeChange } from "@/lib/recipes/versions";

export type ActionResult = { ok: true; message?: string; entryId?: string } | { ok: false; error: string };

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

/** The heart: this one we like, also before it has been made and rated. */
export async function setFavorite(recipeId: string, favorite: boolean): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.from("recipes").update({ favorite }).eq("id", recipeId);
  if (error) return { ok: false, error: "Kunne ikke lagre. Prøv igjen." };
  revalidatePath("/mat", "layout");
  return { ok: true, message: favorite ? "Lagt til i favorittene" : "Ikke lenger favoritt" };
}

/** A dish that was changed for one evening becomes one of the family's recipes. */
export async function keepRecipe(recipeId: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("recipes").select("title, original:based_on(title)").eq("id", recipeId).eq("one_off", true).maybeSingle();
  const recipe = data as unknown as { title: string; original: { title: string } | null } | null;
  if (!recipe) return { ok: false, error: "Fant ikke oppskriften." };
  const title = recipe.original ? versionTitle(recipe.title, recipe.original.title) : recipe.title;
  must(await supabase.from("recipes").update({ title, archived: false, one_off: false }).eq("id", recipeId));
  revalidatePath("/mat", "layout");
  return { ok: true, message: "Lagret i oppskriftene" };
}

/** «Endre oppskrift»: saves what was changed in the form. Works for every recipe, however it was added. */
export async function editRecipe(recipeId: string, input: RecipeForm, day: string | null): Promise<ActionResult> {
  const profile = await requireProfile();
  const parsed = RecipeFormSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Noe av teksten er for lang. Kort ned og prøv igjen." };
  const ctx = { admin: createAdminClient(), householdId: profile.household_id, userId: profile.id };
  const found = await loadRecipe(ctx, recipeId);
  if (!found) return { ok: false, error: "Fant ikke oppskriften." };
  const res = formToEdit(parsed.data, found.recipe, found.ingredients);
  if ("error" in res) return { ok: false, error: res.error };
  if (res.edit) {
    const versionId = await saveRecipeChange(ctx.admin, {
      recipeId,
      householdId: ctx.householdId,
      changes: res.edit.changes,
      ingredients: res.edit.ingredients,
      note: res.edit.note,
      author: profile.display_name.split(" ")[0] || "Appen",
      source: "app",
    });
    if (!versionId) return { ok: false, error: "Kunne ikke lagre endringen. Prøv igjen." };
    await logActivity("edited_recipe", "recipe", recipeId, { changed: res.edit.changed, version_id: versionId });
    if (await refreshMenusUsingRecipe(ctx.admin, recipeId, mondayOf(todayInOslo()), "menu", ctx.householdId).catch(() => false)) revalidatePath("/handleliste");
    revalidatePath("/mat", "layout");
  }
  const query = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? `?dag=${day}` : "";
  redirect(`/mat/oppskrifter/${recipeId}${query}`, RedirectType.replace);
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
export async function addToMenu(recipeId: string, date: string, addMissing?: boolean): Promise<ActionResult> {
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
  let entryId = before?.id as string | undefined;
  if (entryId) {
    const res = await replaceEntry(ctx, entryId, { recipe });
    if (!res) return { ok: false, error: "Kunne ikke legge til." };
    notes = res.notes;
  } else {
    const { data: added } = await supabase.from("meal_plan_entries").insert({ plan_id: plan.id, date, recipe_id: recipeId }).select("id").single();
    if (!added) return { ok: false, error: "Kunne ikke legge til." };
    entryId = added.id as string;
  }
  return afterMenuChange(ctx, plan.id as string, `${recipe.title} er satt opp.`, notes, { entryId, addMissing });
}

type MenuCtx = { admin: ReturnType<typeof createAdminClient>; householdId: string };

/**
 * The list follows an approved menu. An ordered week can't be changed on Oda from here: what the new dinner lacks
 * goes on the list if they said yes to that (addMissing), otherwise they are told.
 */
async function afterMenuChange(
  ctx: MenuCtx,
  planId: string,
  message: string,
  notes: string[],
  dinner: { entryId?: string; addMissing?: boolean } = {},
): Promise<ActionResult & { ok: true }> {
  const list = await followMenu(ctx, [planId]);
  let tail: string | null = null;
  if (list.ordered && dinner.addMissing && dinner.entryId) {
    const names = await addMissingForDinner(ctx.admin, ctx.householdId, planId, dinner.entryId);
    if (!names) tail = "Handlelisten ble ikke oppdatert, så legg det som mangler på den selv.";
    else tail = names.length ? `Lagt på handlelisten: ${names.join(", ").toLowerCase()}.` : "Alt den trenger, er bestilt fra før.";
  } else if (list.ordered && dinner.addMissing === undefined) {
    tail = "Uka er alt bestilt, så legg det som mangler på handlelisten selv.";
  }
  revalidatePath("/", "layout");
  return { ok: true, message: [message, ...notes, tail].filter(Boolean).join(" "), entryId: dinner.entryId };
}

/** What can stand beside a dinner: side dishes that suit it first, the rest, and desserts. */
export async function dinnerSides(entryId: string): Promise<SideChoices | null> {
  const profile = await requireProfile();
  return sideChoices({ admin: createAdminClient(), householdId: profile.household_id, userId: profile.id }, entryId);
}

/** Puts a side dish or dessert beside a dinner, or takes it away. The rest of the dinner stays as it is. */
export async function setSide(entryId: string, recipeId: string, on: boolean, addMissing?: boolean): Promise<(ActionResult & { ok: true; choices: SideChoices | null }) | { ok: false; error: string }> {
  const profile = await requireProfile();
  const ctx = { admin: createAdminClient(), householdId: profile.household_id, userId: profile.id };
  const [entry, { data: recipe }, { count }] = await Promise.all([
    entryById(ctx, entryId),
    ctx.admin.from("recipes").select("title, meals").eq("id", recipeId).eq("household_id", ctx.householdId).maybeSingle(),
    ctx.admin.from("meal_plan_sides").select("id", { count: "exact", head: true }).eq("entry_id", entryId).eq("household_id", ctx.householdId),
  ]);
  if (!entry) return { ok: false, error: "Fant ikke middagen." };
  if (!recipe || (on && !isExtra(recipe))) return { ok: false, error: "Fant ikke siderettene." };
  if (on && (count ?? 0) >= MAX_SIDES) return { ok: false, error: `Det er plass til ${MAX_SIDES} ved siden av en middag. Ta bort noe først.` };
  const { error } = on
    ? await ctx.admin.from("meal_plan_sides").upsert({ household_id: ctx.householdId, entry_id: entryId, recipe_id: recipeId }, { onConflict: "entry_id,recipe_id", ignoreDuplicates: true })
    : await ctx.admin.from("meal_plan_sides").delete().eq("entry_id", entryId).eq("recipe_id", recipeId).eq("household_id", ctx.householdId);
  if (error) return { ok: false, error: "Kunne ikke lagre. Prøv igjen." };
  const done = await afterMenuChange(ctx, entry.plan_id, on ? `${recipe.title} er lagt til.` : `${recipe.title} er tatt bort.`, [], { entryId, addMissing: on ? addMissing : false });
  return { ...done, choices: await sideChoices(ctx, entryId).catch(() => null) };
}

/** «Planlegg» on a side dish or dessert: beside the dinner that is planned that day. */
export async function addSideToDay(recipeId: string, date: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("meal_plan_entries").select("id, title, recipe:recipes(title)").eq("date", date).maybeSingle();
  const dinner = data as unknown as { id: string; title: string | null; recipe: { title: string } | null } | null;
  if (!dinner) return { ok: false, error: "Det er ingen middag den dagen ennå. Velg middag først." };
  const res = await setSide(dinner.id, recipeId, true);
  return res.ok ? { ok: true, message: `Satt opp sammen med ${dinner.recipe?.title ?? dinner.title ?? "middagen"}. ${res.message ?? ""}`.trim() } : res;
}

export type Alternative = {
  id: string;
  title: string;
  minutes: number | null;
  rating: number | null;
  favorite: boolean;
  /** Groceries it uses, how many of them are in the week's menu already, and what must be bought in addition. */
  total: number;
  shared: number;
  extra: string[];
  sameKind: { kind: string; date: string } | null;
  /** The day has a big batch, and this dish isn't one to make a lot of. */
  losesBatch: boolean;
};

/** Dinners that would suit this day, best first. */
export async function dinnerAlternatives(date: string): Promise<Alternative[]> {
  const profile = await requireProfile();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  const admin = createAdminClient();
  const [{ suggestions, bigBatch }, { diet }] = await Promise.all([dinnerSuggestions(admin, profile.household_id, date), foodSettings(admin, profile.household_id)]);
  let top = suggestions.slice(0, 20);
  if (diet && hasAnthropicKey()) {
    const bad = await againstDiet(admin, { householdId: profile.household_id, userId: profile.id }, top, diet);
    top = top.filter((r) => !bad.has(r.id));
  }
  return top.map(({ id, title, tags, minutes, rating, favorite, total, shared, extra, sameKind }) => ({
    id,
    title,
    minutes,
    rating,
    favorite,
    total,
    shared,
    extra,
    sameKind,
    losesBatch: bigBatch && !isBatchFriendly(title, tags),
  }));
}

/** Puts something else on one day; the rest of the menu stays. */
export async function setDinner(date: string, choice: { recipeId: string } | { title: string }, addMissing?: boolean): Promise<ActionResult> {
  const profile = await requireProfile();
  if ("recipeId" in choice) return addToMenu(choice.recipeId, date, addMissing);
  const title = choice.title.trim().slice(0, 120);
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "Skriv hva dere skal ha." };
  const supabase = await createClient();
  const { data: plan } = await supabase.from("meal_plans").upsert({ week_start: mondayOf(date) }, { onConflict: "household_id,week_start" }).select("id").single();
  if (!plan) return { ok: false, error: "Kunne ikke lage ukesmeny." };
  const ctx = { admin: createAdminClient(), householdId: profile.household_id };
  const { data: before } = await supabase.from("meal_plan_entries").select("id").eq("plan_id", plan.id).eq("date", date).maybeSingle();
  let notes: string[] = [];
  let entryId = before?.id as string | undefined;
  if (entryId) {
    const res = await replaceEntry(ctx, entryId, { title });
    if (!res) return { ok: false, error: "Kunne ikke lagre. Prøv igjen." };
    notes = res.notes;
  } else {
    entryId = must(await supabase.from("meal_plan_entries").insert({ plan_id: plan.id, date, title, items: itemsForSimple(title) }).select("id").single()).data!.id as string;
  }
  // Nothing to buy for "Middag hos besteforeldre".
  return afterMenuChange(ctx, plan.id as string, `${title} er satt opp.`, notes, { entryId, addMissing: itemsForSimple(title).length ? addMissing : false });
}

/** What goes with the dish follows along quietly; it isn't a change to show or to count. */
const dishOnly = (change: DishChange) => ({ ...change, passer_med: undefined });

/** What checks a changed recipe and works out what is different. Throws ToolError when it doesn't hold together. */
async function plannedChange(ctx: MenuCtx & { userId: string }, entryId: string, change: DishChange) {
  const entry = await entryById(ctx, entryId);
  const found = entry?.recipe_id ? await loadRecipe(ctx, entry.recipe_id) : null;
  if (!entry || !found) return null;
  const edit = planRecipeEdit(dishOnly(change), found.recipe, found.ingredients);
  return { entry, ...found, edit };
}

export type DishPreview = { title: string; renamed: boolean; note: string; diff: DishDiff; steps: string[]; stepsChanged: boolean; minutes: number | null };

/** "Gjøre endringer?": asks Claude for the dish with that change, and shows what would be different. Saves nothing. */
export async function previewDishChange(entryId: string, wish: string): Promise<{ ok: true; change: DishChange; preview: DishPreview } | { ok: false; error: string }> {
  const profile = await requireProfile();
  const text = wish.trim().slice(0, 500);
  if (!text) return { ok: false, error: "Skriv hva dere vil endre." };
  const ctx = { admin: createAdminClient(), householdId: profile.household_id, userId: profile.id };
  const entry = await entryById(ctx, entryId);
  const dish = entry?.recipe_id ? await loadRecipe(ctx, entry.recipe_id) : null;
  if (!entry || !dish) return { ok: false, error: "Fant ikke middagen." };
  try {
    const [plan, { diet }] = await Promise.all([planForShopping(ctx.admin, entry.plan_id), foodSettings(ctx.admin, ctx.householdId)]);
    const others = (plan?.entries ?? []).filter((e) => e.id !== entryId);
    const alsoBuying = [...groceries(others.flatMap((e) => [...e.ingredients.filter((i) => !i.optional).map((i) => i.name), ...(e.items ?? []).map((l) => parseIngredientLine(l).name)])).values()];
    const change = await proposeDishChange(ctx.admin, ctx, dish, text, { alsoBuying, diet });
    const edit = planRecipeEdit(dishOnly(change), dish.recipe, dish.ingredients);
    if (!edit.changed.length) return { ok: false, error: "Claude fant ikke noe å endre. Prøv å skrive det litt mer konkret." };
    const factor = scaleFactor(Number(dish.recipe.base_servings), entry.adults, entry.children);
    return {
      ok: true,
      change,
      preview: {
        title: (edit.changes.title as string | undefined) ?? dish.recipe.title,
        renamed: "title" in edit.changes,
        note: edit.note,
        diff: dishDiff(dish.ingredients, edit.ingredients ?? dish.ingredients, factor),
        steps: (edit.changes.steps as string[] | undefined) ?? dish.recipe.steps,
        stepsChanged: "steps" in edit.changes,
        minutes: change.total_min,
      },
    };
  } catch (err) {
    if (err instanceof AiUnavailable) return { ok: false, error: err.message };
    if (err instanceof ToolError) return { ok: false, error: "Claude klarte ikke å endre retten denne gangen. Prøv igjen." };
    if (err instanceof Anthropic.AnthropicError) return { ok: false, error: "Claude svarte ikke. Prøv igjen om litt." };
    throw err;
  }
}

/** The family said yes to a change: keeps it for this dinner only, as a recipe of its own, or in the recipe itself. */
export async function saveDishChange(entryId: string, input: DishChange, saveAs: SaveAs, addMissing?: boolean): Promise<(ActionResult & { ok: true; recipeId: string }) | { ok: false; error: string }> {
  const profile = await requireProfile();
  const failed = { ok: false as const, error: "Kunne ikke lagre endringen. Prøv igjen." };
  const parsed = DishChangeSchema.safeParse(input);
  if (!parsed.success || !["denne", "ny", "endre"].includes(saveAs)) return failed;
  const change = parsed.data;
  const ctx = { admin: createAdminClient(), householdId: profile.household_id, userId: profile.id };
  let plan: Awaited<ReturnType<typeof plannedChange>>;
  try {
    plan = await plannedChange(ctx, entryId, change);
  } catch (err) {
    if (err instanceof ToolError) return failed;
    throw err;
  }
  if (!plan) return { ok: false, error: "Fant ikke middagen." };
  const { recipe, ingredients, edit } = plan;
  const tags = [...new Set(change.merkelapper.map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
  const withoutOda = tags.filter((t) => t !== ODA_FAVORITE_TAG);
  const goesWith = [...new Set(change.passer_med)].slice(0, 3);

  let version: { id: string; title: string };
  let message: string;
  // Already a dish for this evening only: no need for another copy.
  if (saveAs === "endre" || (saveAs === "denne" && recipe.one_off)) {
    const saved = await saveRecipeChange(ctx.admin, {
      recipeId: recipe.id,
      householdId: ctx.householdId,
      changes: { ...edit.changes, tags: recipe.tags.includes(ODA_FAVORITE_TAG) ? [...withoutOda, ODA_FAVORITE_TAG] : withoutOda, goes_with: goesWith },
      ingredients: edit.ingredients,
      note: edit.note,
      author: "Claude",
      source: "claude",
    });
    if (!saved) return failed;
    version = { id: recipe.id, title: (edit.changes.title as string | undefined) ?? recipe.title };
    message = recipe.one_off ? "Endringen er lagret for denne middagen." : "Oppskriften er endret.";
  } else {
    const title = change.tittel.trim() || recipe.title;
    const { data: row } = await ctx.admin
      .from("recipes")
      .insert({
        household_id: ctx.householdId,
        created_by: ctx.userId,
        title: saveAs === "ny" ? versionTitle(title, recipe.title) : title,
        description: change.beskrivelse?.trim() || null,
        total_minutes: change.total_min,
        active_minutes: change.aktiv_min,
        difficulty: recipe.difficulty,
        base_servings: recipe.base_servings,
        servings_adults: recipe.servings_adults,
        servings_children: recipe.servings_children,
        tags: withoutOda,
        meals: recipe.meals ?? ["middag"],
        side_kinds: recipe.side_kinds ?? [],
        goes_with: goesWith,
        steps: (edit.changes.steps as string[] | undefined) ?? recipe.steps,
        source_url: recipe.source_url,
        source_name: recipe.source_name,
        based_on: recipe.one_off ? (recipe.based_on ?? null) : recipe.id,
        one_off: saveAs === "denne",
        archived: saveAs === "denne",
      })
      .select("id, title")
      .single();
    if (!row) return failed;
    version = row as { id: string; title: string };
    const { error } = await ctx.admin.from("recipe_ingredients").insert(
      (edit.ingredients ?? ingredients).map(({ name, quantity, unit, category, optional, note, alternatives }, position) => ({
        name,
        quantity,
        unit,
        category,
        optional,
        note,
        alternatives,
        position,
        recipe_id: version.id,
        household_id: ctx.householdId,
      })),
    );
    if (error) {
      await ctx.admin.from("recipes").delete().eq("id", version.id);
      return failed;
    }
    message = saveAs === "ny" ? `${version.title} er lagret som egen oppskrift og satt opp.` : `Endringen gjelder bare denne middagen.`;
  }

  const switched = await switchVersion(ctx, entryId, version);
  if (!switched) return failed;
  await logActivity("changed_dinner", "recipe", version.id, { save_as: saveAs, note: edit.note });
  if (version.id === recipe.id) await refreshMenusUsingRecipe(ctx.admin, recipe.id, mondayOf(todayInOslo()), "menu", ctx.householdId);
  const done = await afterMenuChange(ctx, switched.planId, message, switched.notes, { entryId, addMissing });
  return { ...done, recipeId: version.id };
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

/** Drag and drop in the menu: the dinners on the two days trade places. */
export async function moveMenuEntry(from: string, to: string): Promise<ActionResult> {
  const profile = await requireProfile();
  if (![from, to].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) return { ok: false, error: "Ugyldig dato." };
  const ctx = { admin: createAdminClient(), householdId: profile.household_id, userId: profile.id };
  const res = await moveDinner(ctx, from, to);
  if (!res) return { ok: false, error: "Kunne ikke flytte middagen. Prøv igjen." };
  await logActivity("moved_dinner", "meal_plan", res.planIds[0], { from, to });
  const day = (d: string) => formatDay(d, { weekday: "long" }).toLowerCase();
  const [first, second] = res.titles;
  const message = res.notes.length ? "" : `${first} er flyttet til ${day(to)}${second ? `, og ${second} til ${day(from)}` : ""}.`;
  // The groceries are the same, so an ordered week needs nothing more.
  return afterMenuChange(ctx, res.planIds[0], message, res.notes, { addMissing: false });
}

export async function removeMenuEntry(entryId: string): Promise<ActionResult> {
  const profile = await requireProfile();
  const ctx = { admin: createAdminClient(), householdId: profile.household_id };
  const res = await removeEntry(ctx, entryId);
  if (!res) return { ok: false, error: "Fant ikke middagen." };
  return afterMenuChange(ctx, res.planId, "Middagen er fjernet.", res.notes, { addMissing: false });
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
  meals?: string[];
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
  const profile = await requireProfile();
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
  const meals = MEALS.filter((m) => form.getAll("meals").includes(m));
  const id = await insertRecipe({
    ...(meals.length ? { meals } : {}),
    title,
    description: String(form.get("description") ?? "").trim() || null,
    total_minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : null,
    active_minutes: Number.isFinite(active) && active > 0 ? active : null,
    difficulty: ["enkel", "middels", "krevende"].includes(difficulty) ? difficulty : null,
    steps,
    ingredients,
  });
  if (!id) return { ok: false, error: "Kunne ikke lagre oppskriften." };
  await classifyRecipe(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, id, meals.length ? meals : undefined);
  revalidatePath("/mat", "layout");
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
