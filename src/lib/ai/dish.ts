import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recipeOut, type IngredientRow, type RecipeRow } from "@/lib/mcp/recipe-edit";
import { DishChangeSchema, type DishChange } from "@/lib/recipes/dish-change";
import { SIDE_RULES } from "./classify";
import { AI_MODEL_LIGHT } from "./config";
import { AiUnavailable, aiSession } from "./run";

const Schema = z.object({
  svar: z.string().nullable().describe("Bare når ønsket ikke er en endring av denne retten: én setning om hvorfor, ellers null"),
  oppskrift: DishChangeSchema.nullable().describe("Hele oppskriften etter endringen, eller null når det ikke er en endring av retten"),
});

/** "Gjør om til chili con carne": writes the whole recipe again with that change. Nothing is saved. */
export async function proposeDishChange(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string },
  dish: { recipe: RecipeRow; ingredients: IngredientRow[] },
  wish: string,
  week: { alsoBuying: string[]; diet: string | null },
): Promise<DishChange> {
  const { client, record } = await aiSession(admin, { ...ctx, feature: "dish_change" });
  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 8000,
    system: `Du endrer én middagsoppskrift slik familien ber om (2 voksne og 1 lite barn, i Oslo). Svar på norsk bokmål.
- Gjør det de ber om, og det som må følge med: mengder, krydder, tider og steg. La alt annet stå ordrett som før, også ingrediensnavnene.
- Mengdene gjelder samme antall porsjoner som oppskriften har nå. Bruk mengder som er vanlige å kjøpe.
- Må noe nytt inn, velg helst blant varene de likevel kjøper denne uka, når det passer i retten. Skriv da varen med samme navn som der.
- Gi retten nytt navn når det er blitt en annen rett (Chili sin carne → Chili con carne). Ellers behold navnet.
- Rett merkelappene, særlig hva slags mat det er: vegetar, kylling, kjøttdeig, fisk, skalldyr, svin, lam.
- passer_med: ${SIDE_RULES}
- Følg kostholdet når det er oppgitt, med mindre de ber om noe annet nå.
- Ber de om noe som ikke er en endring av retten, som en helt annen middag eller et spørsmål, sett oppskrift til null og svar kort. Skal de ha en annen middag, vis til «Bytt».`,
    messages: [
      {
        role: "user",
        content: [
          `Ønsket endring: ${wish}`,
          `Oppskriften nå: ${JSON.stringify(recipeOut(dish.recipe, dish.ingredients, undefined, true))}`,
          `Kjøpes likevel denne uka: ${week.alsoBuying.join(", ") || "ikke kjent"}`,
          `Kosthold: ${week.diet ?? "ikke oppgitt"}`,
        ].join("\n\n"),
      },
    ],
    output_config: { effort: "medium", format: zodOutputFormat(Schema) },
  });
  await record(response.usage, response.model);
  const out = response.parsed_output;
  if (response.stop_reason === "refusal" || !out) throw new AiUnavailable("Claude klarte ikke å endre retten denne gangen. Prøv igjen.");
  if (!out.oppskrift) throw new AiUnavailable(out.svar?.trim() || "Skriv hva dere vil endre i retten.");
  return out.oppskrift;
}
