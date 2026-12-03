import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatDay } from "@/lib/dates";
import { TOOLS } from "@/lib/mcp/tools";
import { AI_MODEL } from "./config";
import { AiUnavailable, aiSession } from "./run";

const MenuSchema = z.object({
  begrunnelse: z.string().describe("2–3 setninger om hvorfor menyen ser slik ut, på norsk."),
  dager: z.array(
    z.object({
      dato: z.string().describe("ÅÅÅÅ-MM-DD"),
      oppskrift_id: z.string().nullable().describe("id fra oppskriftslisten, eller null"),
      tittel: z.string().nullable().describe("Fritekst når det ikke er en oppskrift, f.eks. «Fiskepinner og råkost»"),
      notat: z.string().nullable(),
      voksne: z.number().int(),
      barn: z.number().int(),
    }),
  ),
});

export const MENU_GUIDE = `Du planlegger middager for en familie i Oslo: 2 voksne og 1 lite barn.
- Velg fra familiens oppskrifter. Prioriter retter merket prioritert_neste_uke, de med høy karakter, og retter som deler ingredienser
  (f.eks. samme grønnsaker eller rester som kan brukes igjen), så handlelisten blir kort og lite kastes.
- Varier mellom fisk (minst to ganger), kylling/kjøtt og vegetar. Ikke gjenta retter fra de siste to ukene.
- Hverdager: hold aktiv tid lav (helst under 30 min). Mer tidkrevende retter passer i helgen.
- Når en voksen er borte en kveld (julebord, D&D, LAN, trening, venner o.l.), foreslå en svært enkel middag for 1 voksen + 1 barn:
  gjerne ferdigmat som fiskegrateng fra disken, fiskepinner, tomatsuppe med makaroni, pannekaker eller rester. Sett voksne=1, barn=1
  og skriv kort i notat hvorfor.
- Én middag per dag. Bruk fritekst-tittel for enkle løsninger uten oppskrift.`;

/** Asks Claude for a week's dinners and saves them as a proposal the family approves in the app. */
export async function proposeMenu(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string },
  weekStart: string,
  wishes: string,
  calendarNotes: string[],
) {
  const { client, record } = await aiSession(admin, { ...ctx, feature: "menu" });
  const toolCtx = { admin, householdId: ctx.householdId, userId: ctx.userId };
  const recipes = await TOOLS.find((t) => t.name === "hent_oppskrifter")!.run(toolCtx, {});
  const { data: recent } = await admin
    .from("meal_plan_entries")
    .select("date, title, recipe:recipes(title)")
    .eq("household_id", ctx.householdId)
    .gte("date", addDays(weekStart, -14))
    .lt("date", weekStart);

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(weekStart, i);
    return `${d} (${formatDay(d, { weekday: "long" })})`;
  });

  const response = await client.messages.parse({
    model: AI_MODEL,
    max_tokens: 16000,
    system: MENU_GUIDE,
    messages: [
      {
        role: "user",
        content: [
          `Lag middagsmeny for uka som starter ${weekStart}. Dager: ${days.join(", ")}.`,
          calendarNotes.length ? `Kalenderen denne uka (kvelder):\n${calendarNotes.join("\n")}` : "Ingen kalenderhendelser er kjent.",
          wishes.trim() ? `Ønsker fra familien: ${wishes.trim()}` : "",
          `Siste to ukers middager: ${JSON.stringify(recent ?? [])}`,
          `Oppskrifter: ${JSON.stringify(recipes)}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
    output_config: { format: zodOutputFormat(MenuSchema) },
  });
  await record(response.usage, response.model);

  if (response.stop_reason === "refusal" || !response.parsed_output) {
    throw new AiUnavailable("Claude klarte ikke å lage et forslag denne gangen. Prøv igjen.");
  }
  const menu = response.parsed_output;
  await TOOLS.find((t) => t.name === "lagre_ukesmeny_forslag")!.run(toolCtx, {
    uke_start: weekStart,
    notat: menu.begrunnelse,
    dager: menu.dager,
  });
  return menu;
}
