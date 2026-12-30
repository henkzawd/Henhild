import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatDay } from "@/lib/dates";
import { TOOLS } from "@/lib/mcp/tools";
import { AI_MODEL } from "./config";
import { MENU_RULES } from "@/lib/menu/guide";
import { planningFacts } from "@/lib/menu/planning";
import { AiUnavailable, aiSession } from "./run";

const MenuSchema = z.object({
  begrunnelse: z.string().describe("2–3 setninger om hvorfor menyen ser slik ut, på norsk."),
  dager: z.array(
    z.object({
      dato: z.string().describe("ÅÅÅÅ-MM-DD"),
      oppskrift_id: z.string().nullable().describe("id fra oppskriftslisten, eller null"),
      tittel: z.string().nullable().describe("Fritekst når det ikke er en oppskrift, f.eks. «Fiskepinner og råkost»"),
      notat: z.string().nullable().describe("Bare om denne dagen. Aldri påminnelser til en annen dag"),
      voksne: z.number().int(),
      barn: z.number().int(),
      ekstra_porsjoner: z.number().describe("Voksenporsjoner utover kveldens middag når retten lages i stor porsjon, ellers 0"),
      resten_til: z.enum(["middag", "matpakke", "fryser"]).nullable().describe("Hva resten blir til, når ekstra_porsjoner er over 0"),
      rester_fra: z.string().nullable().describe("ÅÅÅÅ-MM-DD: dagen maten ble laget, når denne dagen spiser rester. Ellers null"),
      varer: z.array(z.string()).describe("Det som må kjøpes til en middag uten oppskrift, mengde først. Ellers tom"),
    }),
  ),
});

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
  const recipes = await TOOLS.find((t) => t.name === "hent_oppskrifter")!.run(toolCtx, { gruppe: "middag" });
  const { data: recent } = await admin
    .from("meal_plan_entries")
    .select("date, title, recipe:recipes(title)")
    .eq("household_id", ctx.householdId)
    .gte("date", addDays(weekStart, -14))
    .lt("date", weekStart);

  const facts = await planningFacts(admin, ctx.householdId, weekStart);

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(weekStart, i);
    return `${d} (${formatDay(d, { weekday: "long" })})`;
  });

  const response = await client.messages.parse({
    model: AI_MODEL,
    max_tokens: 16000,
    system: `Du planlegger ukens middager.\n${MENU_RULES}`,
    messages: [
      {
        role: "user",
        content: [
          `Lag middagsmeny for uka som starter ${weekStart}. Dager: ${days.join(", ")}.`,
          calendarNotes.length ? `Kalenderen denne uka (kvelder):\n${calendarNotes.join("\n")}` : "Ingen kalenderhendelser er kjent.",
          wishes.trim() ? `Ønsker fra familien: ${wishes.trim()}` : "",
          `Om uka: ${JSON.stringify(facts)}`,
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
