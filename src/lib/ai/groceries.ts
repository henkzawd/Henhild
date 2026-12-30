import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "@/lib/supabase/all-rows";
import { TOOLS } from "@/lib/mcp/tools";
import { toBase, type PriceLine } from "@/lib/shopping/prices";
import { savePrices } from "@/lib/shopping/prices-server";
import { AI_MODEL_LIGHT } from "./config";
import { AiUnavailable, aiSession } from "./run";

type Ctx = { householdId: string; userId: string };

/** What we actually paid, from scanned receipts the last six months (newest first). */
async function receiptPrices(admin: SupabaseClient, householdId: string) {
  const since = new Date(Date.now() - 183 * 86_400_000).toISOString().slice(0, 10);
  type Row = { name: string; quantity: number | null; unit: string | null; price_nok: number; discounted: boolean; receipt: { store: string | null; purchased_on: string | null } };
  const rows = await allRows<Row>((from, to) =>
    admin
      .from("receipt_items")
      .select("name, quantity, unit, price_nok, discounted, receipt:receipts!inner(store, purchased_on)")
      .eq("household_id", householdId)
      .gte("receipt.purchased_on", since)
      .order("id")
      .range(from, to),
  );
  return rows.map((r) =>
    [r.receipt.purchased_on ?? "?", r.receipt.store ?? "?", r.name, r.quantity ? `${r.quantity}${r.unit ?? ""}` : "", `${Number(r.price_nok)} kr`, r.discounted ? "tilbud" : ""]
      .filter(Boolean)
      .join(" | "),
  );
}

const PriceSchema = z.object({
  priser: z.array(
    z.object({
      nr: z.number().int().describe("Nummeret på linjen"),
      produkt: z.string().nullable().describe("Vanlig, rimelig pakning, f.eks. «Gulrøtter 1 kg»"),
      pris: z.number().nullable().describe("Pris i kroner for ÉN slik pakning, eller null hvis du ikke har grunnlag for et anslag"),
      pakke: z.number().nullable().describe("Hvor mye én pakning er, i enheten som står på linjen. Null når linjen er uten mengde."),
    }),
  ),
});

/**
 * Asks Claude what things cost, once per thing: the answers are remembered, so only new items are asked about.
 * Builds on scanned receipts when there are any, but never needs them.
 */
export async function estimatePrices(admin: SupabaseClient, ctx: Ctx, lines: PriceLine[]) {
  const todo = lines.slice(0, 80);
  if (!todo.length) return;
  const { client, record } = await aiSession(admin, { ...ctx, feature: "prices" });
  const history = await receiptPrices(admin, ctx.householdId);
  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 8000,
    system: `Du anslår hva dagligvarer koster hos Oda i Norge (kroner) for en familie i Oslo.
For hver linje: velg en vanlig, rimelig pakning, og gi prisen for én pakning og hvor mye den inneholder, målt i enheten som står på linjen.
Eksempler: «Løk, målt i stk» → en pose på 1 kg er omtrent 8 stk, så pakke=8. «Melk, målt i ml» → 1 liter, pakke=1000. «Hvitløk, målt i fedd» → pakke=20.
Bruk familiens egne kvitteringer når samme vare finnes der. Ikke regn med tilbud. Ikke skriv noe annet enn svaret.`,
    messages: [
      {
        role: "user",
        content: [
          todo.map((l, i) => `${i + 1}. ${l.name}, ${l.quantity === null ? "uten mengde (prisen for det en familie vanligvis kjøper)" : `målt i ${toBase(l.quantity, l.unit).base}`}`).join("\n"),
          history.length ? `Kvitteringer (dato | butikk | vare | mengde | pris | tilbud):\n${history.slice(0, 600).join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
    output_config: { format: zodOutputFormat(PriceSchema) },
  });
  await record(response.usage, response.model);
  if (response.stop_reason === "refusal" || !response.parsed_output) throw new AiUnavailable("Claude fant ikke prisene denne gangen.");
  const answers = new Map(response.parsed_output.priser.map((p) => [p.nr, p]));
  await savePrices(
    admin,
    ctx.householdId,
    todo.map((l, i) => {
      const a = answers.get(i + 1);
      const { base } = toBase(l.quantity, l.unit);
      // Without a pack size a measured amount can't be priced.
      const ok = a?.pris != null && a.pris > 0 && a.pris < 5000 && (base === "" || (a.pakke != null && a.pakke > 0));
      return { name: l.name, base, product: a?.produkt ?? null, packPrice: ok ? a!.pris : null, packAmount: ok && base !== "" ? a!.pakke : null, source: "anslag" as const };
    }),
  );
}

const SavingSchema = z.object({
  forslag: z
    .array(
      z.object({
        nr: z.number().int().describe("Nummeret på varen på listen"),
        gjor: z.enum(["dropp", "bytt"]),
        til: z.string().nullable().describe("Ny vare med mengde først når den skal byttes, f.eks. «500 g gulrøtter»"),
        sparer: z.number().describe("Omtrent hvor mange kroner det sparer"),
        hvorfor: z.string().describe("Høyst ti ord"),
      }),
    )
    .describe("Høyst 3 forslag, det som sparer mest først"),
});
export type Saving = { itemId: string; name: string; replaceWith: string | null; saves: number; why: string };

/** "Se hva vi kan spare": at most three things to drop or swap. Only when they ask. */
export async function suggestSavings(admin: SupabaseClient, ctx: Ctx, items: (PriceLine & { id: string; note: string | null; cost: number | null })[], diet: string | null): Promise<Saving[]> {
  if (!items.length) return [];
  const { client, record } = await aiSession(admin, { ...ctx, feature: "savings" });
  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 3000,
    system: `Du hjelper en familie i Oslo å spare litt på ukens handleliste hos Oda uten at maten blir kjedelig.
Foreslå høyst tre varer som kan droppes eller byttes i noe rimeligere som gjør samme nytte. Foreslå bare det som faktisk monner (minst 15 kr hver).
Ikke dropp noe en middag er avhengig av, ikke rør bleier og annet barnet trenger, og ikke foreslå noe som bryter med kostholdet deres.
Finner du ikke tre gode forslag, gi færre. Skriv kort og på norsk.${diet ? `\nKosthold: ${diet}` : ""}`,
    messages: [
      {
        role: "user",
        content: items
          .map((i, n) => `${n + 1}. ${i.quantity ? `${i.quantity} ${i.unit ?? ""} `.replace(/\s+/g, " ") : ""}${i.name}${i.cost !== null ? `, ca. ${Math.round(i.cost)} kr` : ""}${i.note ? ` (${i.note})` : ""}`)
          .join("\n"),
      },
    ],
    output_config: { format: zodOutputFormat(SavingSchema) },
  });
  await record(response.usage, response.model);
  if (response.stop_reason === "refusal" || !response.parsed_output) throw new AiUnavailable("Claude fant ingen forslag denne gangen. Prøv igjen.");
  return response.parsed_output.forslag
    .filter((f) => items[f.nr - 1] && (f.gjor === "dropp" || f.til?.trim()))
    .slice(0, 3)
    .map((f) => ({
      itemId: items[f.nr - 1].id,
      name: items[f.nr - 1].name,
      replaceWith: f.gjor === "bytt" ? f.til!.trim() : null,
      saves: Math.max(0, Math.round(f.sparer)),
      why: f.hvorfor,
    }));
}

const DietSchema = z.object({ passer_ikke: z.array(z.number().int()).describe("Numrene på rettene som bryter med kostholdet") });

/** Which of these dishes go against what the family has written about their diet. */
export async function dietConflicts(admin: SupabaseClient, ctx: Ctx, dishes: { title: string; ingredients: string[] }[], diet: string): Promise<Set<number>> {
  const { client, record } = await aiSession(admin, { ...ctx, feature: "diet_check" });
  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 1500,
    system: "Du sjekker om middager bryter med det en familie har skrevet om kostholdet sitt (allergier, ting de ikke spiser). Ta bare med retter som tydelig bryter med det.",
    messages: [{ role: "user", content: `Kosthold: ${diet}\n\n${dishes.map((d, i) => `${i}. ${d.title}: ${d.ingredients.join(", ")}`).join("\n")}` }],
    output_config: { format: zodOutputFormat(DietSchema) },
  });
  await record(response.usage, response.model);
  if (response.stop_reason === "refusal" || !response.parsed_output) throw new AiUnavailable("Claude fikk ikke sjekket kostholdet.");
  return new Set(response.parsed_output.passer_ikke);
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
  const log = await allRows<{ name: string }>((from, to) =>
    admin
      .from("purchase_log")
      .select("name")
      .eq("household_id", ctx.householdId)
      .gte("purchased_at", new Date(Date.now() - 90 * 86_400_000).toISOString())
      .order("id")
      .range(from, to),
  );
  const counts = new Map<string, number>();
  for (const r of log) counts.set(r.name.toLowerCase(), (counts.get(r.name.toLowerCase()) ?? 0) + 1);
  const usual = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80);
  if (usual.length < 5) throw new AiUnavailable("Appen trenger litt mer handlehistorikk først. Hak av varer på handlelisten noen uker, så kommer ideene.");

  const { client, record } = await aiSession(admin, { ...ctx, feature: "ideas" });
  const recipes = await TOOLS.find((t) => t.name === "hent_oppskrifter")!.run({ admin, householdId: ctx.householdId, userId: ctx.userId }, { gruppe: "middag" });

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
