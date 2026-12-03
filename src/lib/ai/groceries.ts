import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { TOOLS } from "@/lib/mcp/tools";
import { AI_MODEL_LIGHT } from "./config";
import { AiUnavailable, aiSession } from "./run";

type Ctx = { householdId: string; userId: string };

/** What we actually paid, from scanned receipts the last six months (newest first). */
async function receiptPrices(admin: SupabaseClient, householdId: string) {
  const since = new Date(Date.now() - 183 * 86_400_000).toISOString().slice(0, 10);
  const { data } = await admin
    .from("receipt_items")
    .select("name, quantity, unit, price_nok, discounted, receipt:receipts!inner(store, purchased_on)")
    .eq("household_id", householdId)
    .gte("receipt.purchased_on", since)
    .limit(1500);
  type Row = { name: string; quantity: number | null; unit: string | null; price_nok: number; discounted: boolean; receipt: { store: string | null; purchased_on: string | null } };
  return ((data ?? []) as unknown as Row[]).map((r) =>
    [r.receipt.purchased_on ?? "?", r.receipt.store ?? "?", r.name, r.quantity ? `${r.quantity}${r.unit ?? ""}` : "", `${Number(r.price_nok)} kr`, r.discounted ? "tilbud" : ""]
      .filter(Boolean)
      .join(" | "),
  );
}

const PriceSchema = z.object({
  varer: z.array(
    z.object({
      vare: z.string(),
      pris: z.number().describe("Anslått pris i kroner for mengden på listen"),
      kilde: z.enum(["kvittering", "anslag"]).describe("«kvittering» bare når prisen bygger på deres egne kvitteringer"),
    }),
  ),
  totalt: z.number().describe("Anslått sum i kroner"),
  billigste_butikk: z.string().nullable().describe("Butikken som ser billigst ut ut fra kvitteringene, eller null hvis det ikke er nok data"),
  tips: z.array(z.string()).describe("Høyst 5 konkrete sparetips, f.eks. billigere variant, egne merker, større pakning eller noe som pleier å være på tilbud"),
});
export type PriceCheck = z.infer<typeof PriceSchema>;

/** Rough price of the shopping list, based on our own receipts first and Claude's knowledge of Norwegian grocery prices second. */
export async function priceCheckList(admin: SupabaseClient, ctx: Ctx, listId: string): Promise<PriceCheck> {
  const { data: items } = await admin
    .from("shopping_items")
    .select("name, quantity, unit")
    .eq("household_id", ctx.householdId)
    .eq("list_id", listId)
    .eq("checked", false);
  if (!items?.length) throw new AiUnavailable("Handlelisten er tom.");
  const { client, record } = await aiSession(admin, { ...ctx, feature: "prices" });
  const history = await receiptPrices(admin, ctx.householdId);

  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 6000,
    system: `Du prissjekker handlelisten til en familie i Oslo (dagligvarer i Norge, kroner).
Bruk familiens egne kvitteringer først: siste pris i samme butikk-kjede, uten tilbud hvis det finnes. Ellers et nøkternt anslag for vanlige norske lavpriskjeder (Rema 1000, Kiwi, Extra, Coop Prix).
Ikke lat som du vet dagens tilbud. Skriv kort og på norsk.`,
    messages: [
      {
        role: "user",
        content: [
          `Handlelisten:\n${items.map((i) => `- ${i.quantity ? `${Number(i.quantity)} ${i.unit ?? ""} `.replace(/\s+/g, " ") : ""}${i.name}`).join("\n")}`,
          history.length ? `Kvitteringer (dato | butikk | vare | mengde | pris | tilbud):\n${history.join("\n")}` : "Ingen kvitteringer er skannet ennå.",
        ].join("\n\n"),
      },
    ],
    output_config: { format: zodOutputFormat(PriceSchema) },
  });
  await record(response.usage, response.model);
  if (response.stop_reason === "refusal" || !response.parsed_output) throw new AiUnavailable("Claude klarte ikke prissjekken denne gangen. Prøv igjen.");
  return response.parsed_output;
}

const IdeaSchema = z.object({
  ideer: z.array(
    z.object({
      tittel: z.string(),
      oppskrift_id: z.string().nullable().describe("id fra oppskriftene når retten finnes der, ellers null"),
      hvorfor: z.string().describe("Én kort setning, f.eks. «Dere kjøper ofte laks og brokkoli»"),
      tid_min: z.number().int().nullable(),
      mangler: z.array(z.string()).describe("Varer som må kjøpes i tillegg, med mengde først, f.eks. «1 pk tortilla». Ikke basisvarer som salt, olje og mel."),
    }),
  ),
});
export type MealIdea = z.infer<typeof IdeaSchema>["ideer"][number];

/** Dinner ideas built around what the family usually buys, with what's missing. */
export async function mealIdeasFromPurchases(admin: SupabaseClient, ctx: Ctx, wishes: string): Promise<MealIdea[]> {
  const { data: log } = await admin
    .from("purchase_log")
    .select("name")
    .eq("household_id", ctx.householdId)
    .gte("purchased_at", new Date(Date.now() - 90 * 86_400_000).toISOString())
    .limit(2000);
  const counts = new Map<string, number>();
  for (const r of log ?? []) counts.set((r.name as string).toLowerCase(), (counts.get((r.name as string).toLowerCase()) ?? 0) + 1);
  const usual = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80);
  if (usual.length < 5) throw new AiUnavailable("Appen trenger litt mer handlehistorikk først. Hak av varer på handlelisten noen uker, så kommer ideene.");

  const { client, record } = await aiSession(admin, { ...ctx, feature: "ideas" });
  const recipes = await TOOLS.find((t) => t.name === "hent_oppskrifter")!.run({ admin, householdId: ctx.householdId, userId: ctx.userId }, {});

  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 6000,
    system: `Du foreslår hverdagsmiddager for en familie i Oslo (2 voksne og et lite barn) ut fra det de pleier å kjøpe.
Gi 4 ideer: helst retter fra oppskriftene deres, gjerne én ny rett som passer det de liker. Varier mellom fisk, kjøtt og vegetar.
Velg retter der det meste allerede er blant de vanlige varene, så lite må kjøpes i tillegg. Skriv kort og på norsk.`,
    messages: [
      {
        role: "user",
        content: [
          `Varer de kjøper oftest siste tre måneder (antall ganger): ${usual.map(([n, c]) => `${n} (${c})`).join(", ")}`,
          wishes.trim() ? `Ønske: ${wishes.trim().slice(0, 300)}` : "",
          `Oppskrifter: ${JSON.stringify(recipes)}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
    output_config: { format: zodOutputFormat(IdeaSchema) },
  });
  await record(response.usage, response.model);
  if (response.stop_reason === "refusal" || !response.parsed_output) throw new AiUnavailable("Claude klarte ikke å finne ideer denne gangen. Prøv igjen.");
  return response.parsed_output.ideer;
}
