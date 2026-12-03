import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { categorize } from "@/lib/shopping/categorize";
import { AI_MODEL } from "./config";
import { AiUnavailable, aiSession } from "./run";

const Schema = z.object({
  er_oppskrift: z.boolean().describe("false hvis bildene ikke viser en oppskrift"),
  tittel: z.string(),
  beskrivelse: z.string().nullable().describe("Én kort setning, eller null"),
  kilde: z.string().nullable().describe("Kokebok, blad eller person hvis det står på bildet, ellers null"),
  porsjoner: z.number().int().describe("Antall porsjoner oppskriften er skrevet for; 4 hvis det ikke står"),
  total_minutter: z.number().int().nullable(),
  aktive_minutter: z.number().int().nullable(),
  vanskelighetsgrad: z.enum(["enkel", "middels", "krevende"]).nullable(),
  ingredienser: z.array(
    z.object({
      navn: z.string().describe("Uten mengde og enhet, f.eks. «hakkede tomater»"),
      mengde: z.number().nullable().describe("Som tall, f.eks. 0.5 for ½"),
      enhet: z.string().nullable().describe("Norsk forkortelse: g, kg, dl, l, ml, ss, ts, krm, stk, fedd, boks, pk …"),
    }),
  ),
  steg: z.array(z.string()).describe("Ett steg per punkt, i rekkefølge"),
});

const GUIDE = `Du leser oppskrifter fra bilder (ofte mobilbilder av en kokebok, et blad eller en håndskrevet lapp).
- Skriv av oppskriften så nøyaktig som mulig. Ikke finn på ingredienser eller mengder som ikke står der.
- Bildene kan være sider av samme oppskrift; slå dem sammen til én oppskrift.
- Skriv på norsk. Er oppskriften på et annet språk, oversett den og gjør om til norske mål (g, dl, ss, ts).
- Behold mengdene slik de står for antall porsjoner i oppskriften, og oppgi antall porsjoner.
- Del fremgangsmåten i korte, tydelige steg.
- Anslå tid og vanskelighetsgrad bare hvis det står eller er tydelig.`;

export type PhotoImage = { data: string; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" };

/** Reads one or more photos of a recipe with Claude and returns it in the app's import format. */
export async function recipeFromPhotos(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string },
  images: PhotoImage[],
) {
  const { client, record } = await aiSession(admin, { ...ctx, feature: "recipe_photo" });
  const response = await client.messages.parse({
    model: AI_MODEL,
    max_tokens: 8000,
    system: GUIDE,
    messages: [
      {
        role: "user",
        content: [
          ...images.map((img) => ({
            type: "image" as const,
            source: { type: "base64" as const, media_type: img.mediaType, data: img.data },
          })),
          { type: "text" as const, text: "Lag en oppskrift av dette." },
        ],
      },
    ],
    output_config: { format: zodOutputFormat(Schema) },
  });
  await record(response.usage, response.model);

  const out = response.parsed_output;
  if (response.stop_reason === "refusal" || !out) {
    throw new AiUnavailable("Claude klarte ikke å lese bildet. Prøv igjen, gjerne med et skarpere bilde.");
  }
  if (!out.er_oppskrift || out.ingredienser.length === 0) {
    throw new AiUnavailable("Fant ingen oppskrift på bildet. Ta bildet rett ovenfra, med hele oppskriften synlig.");
  }
  const minutes = (n: number | null) => (n && n > 0 ? n : null);
  return {
    title: out.tittel.trim() || "Oppskrift fra bilde",
    description: out.beskrivelse,
    source_name: out.kilde,
    base_servings: out.porsjoner > 0 && out.porsjoner < 50 ? out.porsjoner : 4,
    total_minutes: minutes(out.total_minutter),
    active_minutes: minutes(out.aktive_minutter),
    difficulty: out.vanskelighetsgrad,
    steps: out.steg.map((s) => s.trim()).filter(Boolean),
    ingredients: out.ingredienser
      .filter((i) => i.navn.trim())
      .map((i) => ({
        name: i.navn.trim(),
        quantity: i.mengde !== null && i.mengde > 0 ? i.mengde : null,
        unit: i.enhet?.trim() || null,
        category: categorize(i.navn),
      })),
  };
}
