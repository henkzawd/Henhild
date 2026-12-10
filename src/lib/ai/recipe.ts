import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { categorize } from "@/lib/shopping/categorize";
import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import type { ImportedRecipe } from "@/lib/recipes/import";
import { AI_MODEL_LIGHT } from "./config";
import { AiUnavailable, aiSession } from "./run";

const Schema = z.object({
  er_oppskrift: z.boolean(),
  tittel: z.string().describe("Rettens navn med vanlig stor forbokstav, ikke bare store bokstaver"),
  beskrivelse: z.string().nullable().describe("Én kort setning om retten, eller null"),
  porsjoner: z.number().nullable().describe("Antall porsjoner oppskriften er til"),
  total_minutter: z.number().nullable(),
  aktive_minutter: z.number().nullable().describe("Forberedelse/aktiv tid, eller null"),
  ingredienser: z
    .array(z.string())
    .describe("Én linje per ingrediens, mengde først slik den står, f.eks. «400 g salsiccia», «1 boks hakkede tomater»"),
  steg: z.array(z.string()).describe("Fremgangsmåten, ett steg per linje, uten nummer"),
});

/**
 * Reads a recipe from the plain text of a web page, for sites whose recipe data is missing
 * or only half filled in (some blogs leave template text like "recipe_description").
 */
export async function readRecipeWithAi(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string | null },
  page: { url: string; text: string; title: string | null },
): Promise<Omit<ImportedRecipe, "image_url" | "source_name" | "source_url">> {
  const { client, record } = await aiSession(admin, { ...ctx, feature: "recipe_import" });
  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 8000,
    system:
      "Du henter ut én matoppskrift fra teksten på en nettside (ofte en norsk matblogg). Ta med alle ingrediensene og hele fremgangsmåten, " +
      "akkurat slik de står, uten å finne på noe. Hopp over reklame, kommentarer, lenker til andre oppskrifter og historien rundt. " +
      "Står ingrediensene i grupper (f.eks. «Saus:»), ta med alle gruppene. Finnes det ingen oppskrift i teksten, sett er_oppskrift=false.",
    messages: [
      {
        role: "user",
        content: `Nettside: ${page.url}\nSidetittel: ${page.title ?? "ukjent"}\n\n${page.text}`,
      },
    ],
    output_config: { format: zodOutputFormat(Schema) },
  });
  await record(response.usage, response.model);
  const out = response.parsed_output;
  if (response.stop_reason === "refusal" || !out || !out.er_oppskrift || !out.ingredienser.length) {
    throw new AiUnavailable("Fant ingen oppskrift på siden. Du kan skrive den inn selv nedenfor.");
  }
  const minutes = (n: number | null) => (n && n > 0 && n < 2000 ? Math.round(n) : null);
  return {
    title: out.tittel.trim().slice(0, 200) || page.title || "Uten navn",
    description: out.beskrivelse?.trim().slice(0, 400) || null,
    base_servings: out.porsjoner && out.porsjoner > 0 && out.porsjoner < 50 ? out.porsjoner : 4,
    total_minutes: minutes(out.total_minutter),
    active_minutes: minutes(out.aktive_minutter),
    steps: out.steg.map((s) => s.trim()).filter(Boolean),
    ingredients: out.ingredienser
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const p = parseIngredientLine(line);
        return { ...p, category: categorize(p.name) };
      }),
  };
}
