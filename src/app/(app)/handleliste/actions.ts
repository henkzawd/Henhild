"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { mainListId, syncMenuToList } from "@/lib/shopping/server";
import { buildShoppingFromMenu } from "@/lib/shopping/from-menu";
import type { MenuIngredient } from "@/lib/shopping/from-menu";

export type ActionResult = { ok: true; message?: string; id?: string } | { ok: false; error: string };

export async function createList(name: string): Promise<ActionResult> {
  await requireProfile();
  const clean = name.trim();
  if (!clean) return { ok: false, error: "Listen trenger et navn." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("shopping_lists")
    .insert({ name: clean, position: Date.now() % 1_000_000 })
    .select("id")
    .single();
  if (error || !data) return { ok: false, error: "Kunne ikke lage listen." };
  revalidatePath("/handleliste");
  return { ok: true, id: data.id };
}

export async function renameList(listId: string, name: string): Promise<ActionResult> {
  await requireProfile();
  if (!name.trim()) return { ok: false, error: "Listen trenger et navn." };
  const supabase = await createClient();
  must(await supabase.from("shopping_lists").update({ name: name.trim() }).eq("id", listId));
  revalidatePath("/handleliste");
  return { ok: true };
}

export async function archiveList(listId: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  if ((await mainListId(supabase)) === listId) return { ok: false, error: "Hovedlisten kan ikke slettes." };
  must(await supabase.from("shopping_lists").update({ archived: true }).eq("id", listId));
  revalidatePath("/handleliste");
  return { ok: true };
}

export async function saveTemplate(listId: string, name: string): Promise<ActionResult> {
  await requireProfile();
  if (!name.trim()) return { ok: false, error: "Malen trenger et navn." };
  const supabase = await createClient();
  const { data: items } = await supabase
    .from("shopping_items")
    .select("name, quantity, unit, category")
    .eq("list_id", listId)
    .eq("checked", false)
    .eq("optional", false)
    .order("category");
  if (!items?.length) return { ok: false, error: "Listen er tom." };
  const { data: tpl, error } = await supabase.from("shopping_templates").insert({ name: name.trim() }).select("id").single();
  if (error || !tpl) return { ok: false, error: "Kunne ikke lagre malen." };
  must(await supabase.from("shopping_template_items").insert(items.map((i, position) => ({ ...i, template_id: tpl.id, position }))));
  revalidatePath("/handleliste");
  return { ok: true, message: `Lagret malen «${name.trim()}»` };
}

export async function applyTemplate(templateId: string, listId: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { data: items } = await supabase
    .from("shopping_template_items")
    .select("name, quantity, unit, category")
    .eq("template_id", templateId)
    .order("position");
  if (!items?.length) return { ok: false, error: "Malen er tom." };
  const { data: existing } = await supabase
    .from("shopping_items")
    .select("name")
    .eq("list_id", listId)
    .eq("checked", false);
  const have = new Set((existing ?? []).map((e) => e.name.toLowerCase()));
  const fresh = items.filter((i) => !have.has(i.name.toLowerCase()));
  if (fresh.length) {
    must(await supabase.from("shopping_items").insert(fresh.map((i) => ({ ...i, list_id: listId, source: "template" }))));
  }
  return { ok: true, message: `La til ${fresh.length} varer` };
}

export async function deleteTemplate(templateId: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("shopping_templates").delete().eq("id", templateId));
  revalidatePath("/handleliste");
  return { ok: true };
}

/** "Lag handleliste" from a week's menu. */
export async function addMenuToShoppingList(planId: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const res = await syncMenuToList(supabase, planId);
  if ("error" in res) return { ok: false, error: res.error };
  revalidatePath("/handleliste");
  revalidatePath("/mat", "layout");
  return { ok: true, message: `Handlelisten er oppdatert med ${res.added} varer` };
}

/** "Handle inn nå" on a recipe: its ingredients for the chosen portions go straight on the list. */
export async function addRecipeToShoppingList(
  recipeId: string,
  adults: number,
  children: number,
  chosenAlternatives: Record<string, number>,
): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { data: recipe } = await supabase
    .from("recipes")
    .select("title, base_servings, ingredients:recipe_ingredients(id, name, quantity, unit, category, optional, note, alternatives)")
    .eq("id", recipeId)
    .single();
  if (!recipe) return { ok: false, error: "Fant ikke oppskriften." };
  const listId = await mainListId(supabase);
  if (!listId) return { ok: false, error: "Fant ingen handleliste." };
  const drafts = buildShoppingFromMenu([
    {
      recipeTitle: recipe.title,
      baseServings: Number(recipe.base_servings),
      adults,
      children,
      includeOptional: false,
      chosenAlternatives,
      ingredients: (recipe.ingredients as MenuIngredient[]).map((i) => ({
        ...i,
        quantity: i.quantity === null ? null : Number(i.quantity),
      })),
    },
  ]);
  const { error } = await supabase
    .from("shopping_items")
    .insert(drafts.map((d) => ({ ...d, list_id: listId, source: "recipe" })));
  if (error) return { ok: false, error: "Kunne ikke legge til." };
  revalidatePath("/handleliste");
  return { ok: true, message: `${drafts.filter((d) => !d.optional).length} varer lagt på handlelisten` };
}
