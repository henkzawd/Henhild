import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifyRecipe } from "@/lib/ai/classify";
import { hasAnthropicKey } from "@/lib/ai/config";
import { readRecipeWithAi } from "@/lib/ai/recipe";
import { extractRecipeFromHtml, isComplete, isSafePublicUrl, metaImage, pageText, pageTitle, type ImportedRecipe } from "./import";

/** A message for the family when a recipe couldn't be imported. */
export class ImportFailed extends Error {}

/**
 * Fetches a recipe page and saves it as a recipe. Uses the page's recipe data when it is complete,
 * otherwise Claude reads the page. Used by "Ny oppskrift" and by the text box.
 */
export async function importRecipe(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string | null },
  url: string,
): Promise<{ id: string; title: string }> {
  if (!isSafePublicUrl(url)) throw new ImportFailed("Lim inn en hel nettadresse som starter med https://");

  let html: string;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "nb-NO,nb;q=0.9,no;q=0.8,en;q=0.5",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new ImportFailed(`Siden svarte ikke (${res.status}).`);
    html = (await res.text()).slice(0, 3_000_000);
  } catch (err) {
    if (err instanceof ImportFailed) throw err;
    throw new ImportFailed("Fikk ikke hentet siden. Sjekk lenken og prøv igjen.");
  }

  const fromData = extractRecipeFromHtml(html, url);
  let recipe: ImportedRecipe;
  if (fromData && isComplete(fromData)) {
    recipe = fromData;
  } else {
    if (!hasAnthropicKey()) throw new ImportFailed("Fant ingen oppskrift på siden. Du kan skrive den inn selv nedenfor.");
    const read = await readRecipeWithAi(admin, ctx, { url, text: pageText(html), title: pageTitle(html) });
    recipe = {
      ...read,
      // Keep what the page's data did have right, like the picture and the times.
      description: read.description ?? fromData?.description ?? null,
      total_minutes: read.total_minutes ?? fromData?.total_minutes ?? null,
      active_minutes: read.active_minutes ?? fromData?.active_minutes ?? null,
      image_url: fromData?.image_url ?? metaImage(html),
      source_url: url,
      source_name: fromData?.source_name ?? new URL(url).hostname.replace(/^www\./, ""),
    };
  }

  const { ingredients, ...fields } = recipe;
  const { data: row, error } = await admin
    .from("recipes")
    .insert({ ...fields, household_id: ctx.householdId, created_by: ctx.userId })
    .select("id")
    .single();
  if (error || !row) throw new ImportFailed("Kunne ikke lagre oppskriften.");
  if (ingredients.length) {
    await admin
      .from("recipe_ingredients")
      .insert(ingredients.map((i, position) => ({ ...i, recipe_id: row.id, household_id: ctx.householdId, position })));
  }
  // Which group it belongs in, and what goes with it. If Claude can't be asked it is a dinner until they say otherwise.
  await classifyRecipe(admin, ctx, row.id as string);
  await admin.from("activity_log").insert({
    household_id: ctx.householdId,
    user_id: ctx.userId,
    source: "app",
    action: "created_recipe",
    entity: "recipe",
    entity_id: row.id,
    details: { source_url: url },
  });
  return { id: row.id as string, title: recipe.title };
}
