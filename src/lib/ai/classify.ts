import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MEALS, SIDE_KINDS, type Meal, type SideKind } from "@/lib/recipes/meals";
import { AI_MODEL_LIGHT, hasAnthropicKey } from "./config";
import { aiSession } from "./run";

const Schema = z.object({
  grupper: z.array(z.enum(MEALS)).describe("Hva retten spises som. Oftest bare én, flere når det er vanlig (pannekaker: middag, frokost, dessert)"),
  tilbehor_type: z.array(z.enum(SIDE_KINDS)).describe("Bare for sideretter: hva slags tilbehør det er. Ellers tom"),
  passer_med: z.array(z.enum(SIDE_KINDS)).describe("Bare for middager: tilbehør som passer og som retten mangler, det beste først, høyst tre. Ellers tom"),
});

export const SIDE_RULES =
  "Tilbehør er bare det som mangler: har retten alt salat, poteter, ris, pasta eller brød i ingrediensene (ikke valgfritt), foreslås ikke det samme, " +
  "og ikke enda en mettende ting når retten er mettende nok. Tom liste er riktig når retten er komplett, som wok med nudler. " +
  "råkost er syrlig eller kremet råkost, agurksalat og coleslaw (til fisk, kjøttkaker, burger). grønnsaker er varme grønnsaker.";

/**
 * Sorts one recipe: which groups it is in, and which side dishes suit it. Asked once per recipe, when it is added (or
 * the first time it is needed); the answer is kept on the recipe, so suggesting a side dish afterwards costs nothing.
 * Returns null when Claude can't be asked now; it is then tried again the next time it is needed.
 */
export async function classifyRecipe(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string | null },
  recipeId: string,
  /** Chosen by the family themselves, so only the rest is worked out. */
  chosen?: Meal[],
): Promise<{ meals: Meal[]; side_kinds: SideKind[]; goes_with: SideKind[] } | null> {
  if (!hasAnthropicKey()) return null;
  try {
    const { data } = await admin
      .from("recipes")
      .select("title, description, tags, ingredients:recipe_ingredients(name, optional)")
      .eq("id", recipeId)
      .eq("household_id", ctx.householdId)
      .maybeSingle();
    if (!data) return null;
    const ingredients = data.ingredients as { name: string; optional: boolean }[];
    const { client, record } = await aiSession(admin, { ...ctx, feature: "recipe_groups" });
    const response = await client.messages.parse(
      {
        model: AI_MODEL_LIGHT,
        max_tokens: 2000,
        system: `Du sorterer én oppskrift for en norsk familie.\n${SIDE_RULES}`,
        messages: [
          {
            role: "user",
            content: [
              `Rett: ${data.title}`,
              data.description ? `Beskrivelse: ${data.description}` : "",
              `Ingredienser: ${ingredients.map((i) => `${i.name}${i.optional ? " (valgfritt)" : ""}`).join(", ") || "ikke oppgitt"}`,
              chosen ? `Familien har selv valgt grupper: ${chosen.join(", ")}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ],
        output_config: { effort: "low", format: zodOutputFormat(Schema) },
      },
      // Someone is waiting for the recipe to be saved.
      { timeout: 15_000, maxRetries: 0 },
    );
    await record(response.usage, response.model);
    const out = response.parsed_output;
    if (response.stop_reason === "refusal" || !out) return null;
    const meals: Meal[] = chosen ?? (out.grupper.length ? [...new Set(out.grupper)] : ["middag"]);
    const sorted = {
      meals,
      side_kinds: meals.includes("siderett") ? [...new Set(out.tilbehor_type)] : [],
      goes_with: meals.includes("middag") ? [...new Set(out.passer_med)].slice(0, 3) : [],
    };
    const { error } = await admin.from("recipes").update(sorted).eq("id", recipeId).eq("household_id", ctx.householdId);
    return error ? null : sorted;
  } catch (err) {
    console.error("Could not sort the recipe", err);
    return null;
  }
}
