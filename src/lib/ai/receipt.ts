import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { categorize } from "@/lib/shopping/categorize";
import { AI_MODEL } from "./config";
import { AiUnavailable, aiSession } from "./run";

const Schema = z.object({
  er_kvittering: z.boolean(),
  butikk: z.string().nullable().describe("Kjede og gjerne sted, f.eks. «Rema 1000 Grünerløkka»"),
  dato: z.string().nullable().describe("ÅÅÅÅ-MM-DD"),
  sum: z.number().nullable().describe("Totalbeløp betalt"),
  varer: z.array(
    z.object({
      navn: z.string().describe("Lesbart norsk varenavn med størrelse, f.eks. «Lettmelk 1 l» for «TINE LETTMELK 1L»"),
      antall: z.number().nullable(),
      enhet: z.string().nullable().describe("stk, kg, l o.l."),
      pris: z.number().describe("Hva linjen kostet totalt, etter rabatt"),
      rabatt: z.boolean().describe("Om varen hadde tilbud/rabatt"),
    }),
  ),
});

export type MediaType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";

/** Reads a photo or screenshot of a receipt and saves the lines as our own price history. */
export async function readReceipt(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string },
  image: { data: string; mediaType: MediaType },
) {
  const { client, record } = await aiSession(admin, { ...ctx, feature: "receipt" });
  const response = await client.messages.parse({
    model: AI_MODEL,
    max_tokens: 16000,
    system:
      "Du leser norske kvitteringer fra dagligvarebutikker. Ta med alle varelinjer. Hopp over pant, bæreposer, betalingslinjer og bonus. " +
      "Rabattlinjer trekkes fra varen de gjelder. Er bildet ikke en kvittering, sett er_kvittering=false og la listen være tom.",
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } },
          { type: "text", text: "Les denne kvitteringen." },
        ],
      },
    ],
    output_config: { format: zodOutputFormat(Schema) },
  });
  await record(response.usage, response.model);
  const out = response.parsed_output;
  if (response.stop_reason === "refusal" || !out) throw new AiUnavailable("Klarte ikke å lese kvitteringen. Prøv et skarpere bilde.");
  if (!out.er_kvittering || !out.varer.length) throw new AiUnavailable("Det ser ikke ut som en kvittering. Ta bilde av hele kvitteringen.");

  const { data: receipt, error } = await admin
    .from("receipts")
    .insert({
      household_id: ctx.householdId,
      created_by: ctx.userId,
      store: out.butikk,
      purchased_on: out.dato && /^\d{4}-\d{2}-\d{2}$/.test(out.dato) ? out.dato : null,
      total_nok: out.sum,
    })
    .select("id")
    .single();
  if (error || !receipt) throw new Error("Kunne ikke lagre kvitteringen.");
  await admin.from("receipt_items").insert(
    out.varer.map((v) => ({
      household_id: ctx.householdId,
      receipt_id: receipt.id,
      name: v.navn.slice(0, 120),
      quantity: v.antall,
      unit: v.enhet,
      price_nok: v.pris,
      category: categorize(v.navn),
      discounted: v.rabatt,
    })),
  );
  return { id: receipt.id as string, store: out.butikk, count: out.varer.length, total: out.sum };
}
