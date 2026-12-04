import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MerchantSummary } from "@/lib/bank/csv";
import { ALL_CATEGORIES, builtInCategory } from "@/lib/budget/categories";
import { AI_MODEL_LIGHT, hasAnthropicKey } from "./config";
import { aiSession } from "./run";

/**
 * After a bank file is uploaded, Claude asks a few questions about shops the family uses often
 * (bakery, coffee roaster, butcher, Vinmonopolet), to learn what they buy where. The answers make
 * "Snart tomt" remind them about bread from the bakery instead of putting it on the Oda list,
 * and put the shop in the right budget category.
 */

export type ShopQuestion = { merchant_key: string; butikk: string; sporsmal: string; alternativer: string[] };
export type ShopAnswer = ShopQuestion & { svar: string };

// Shops worth asking about: not the big grocery chains, bills, transport or subscriptions.
const SKIP = new Set(["Dagligvarer", "Overføringer", "Inntekt", "Bolig og strøm", "Transport", "Abonnementer"]);

/** Frequent shops not asked about before, most visits first. Pure, so it can be tested. */
export function shopCandidates(merchants: MerchantSummary[], asked: Set<string>, limit = 25) {
  return merchants
    .filter((m) => m.count >= 3 && !asked.has(m.merchant))
    .filter((m) => !SKIP.has(builtInCategory(m.example, -1) ?? "Annet"))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

const QuestionSchema = z.object({
  sporsmal: z
    .array(
      z.object({
        merchant_key: z.string().describe("Nøkkelen til butikken, nøyaktig som i listen"),
        butikk: z.string().describe("Pent navn på butikken, f.eks. «Godt Brød» eller «Tim Wendelboe»"),
        sporsmal: z.string().describe("Kort spørsmål på norsk, f.eks. «Dere handler hos Godt Brød nesten hver uke. Hva kjøper dere der vanligvis?»"),
        alternativer: z.array(z.string()).describe("2–4 korte svar å trykke på, f.eks. «Brød», «Brød og bakst», «Kaffe og mat ute»"),
      }),
    )
    .describe("0–4 spørsmål. Bare butikker der svaret sier noe om hva familien kjøper til hjemmet jevnlig."),
});

const ASK_GUIDE = `Du hjelper en familie i Oslo (2 voksne, 1 lite barn) med appen «3. skift».
Appen lærer hva familien kjøper jevnlig, for å minne dem på det før det går tomt. Vanlige dagligvarer handles på Oda eller i
vanlig butikk via handlelisten. Noen ting kjøpes i egne butikker: brød på bakeri, kaffebønner hos et brenneri, kjøtt hos slakter,
fisk hos fiskehandler, vin på Vinmonopolet, bleier på apotek o.l.
Du får butikker fra kontoutskriften som de har handlet i flere ganger. Velg høyst 4 der det er nyttig å vite hva de kjøper
(mat, drikke, husholdning, barneting). Hopp over restauranter og kafeer der det bare er naturlig å spise ute, klesbutikker og
netthandel med alt mulig. Still korte, vennlige spørsmål med svar å trykke på. Ikke spør om det samme to ganger.`;

export async function askAboutShops(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string },
  merchants: MerchantSummary[],
): Promise<ShopQuestion[]> {
  if (!hasAnthropicKey()) return [];
  const { data: notes } = await admin.from("bank_shop_notes").select("merchant_key").eq("household_id", ctx.householdId);
  const candidates = shopCandidates(merchants, new Set((notes ?? []).map((n) => n.merchant_key as string)));
  if (!candidates.length) return [];

  const { client, record } = await aiSession(admin, { ...ctx, feature: "butikker" });
  const rows = candidates.map((m) => ({
    merchant_key: m.merchant,
    tekst_i_banken: m.example.slice(0, 80),
    antall_besok: m.count,
    totalt_kr: m.total,
    vanlig_avstand_dager: m.typicalGapDays,
  }));
  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 4000,
    system: ASK_GUIDE,
    messages: [{ role: "user", content: `Butikker:\n${JSON.stringify(rows)}` }],
    output_config: { format: zodOutputFormat(QuestionSchema) },
  });
  await record(response.usage, response.model);
  const known = new Set(candidates.map((m) => m.merchant));
  return (response.parsed_output?.sporsmal ?? [])
    .filter((q) => known.has(q.merchant_key) && q.sporsmal.trim())
    .slice(0, 4)
    .map((q) => ({ ...q, alternativer: q.alternativer.filter(Boolean).slice(0, 4) }));
}

const AnswerSchema = z.object({
  butikker: z.array(
    z.object({
      merchant_key: z.string(),
      varer: z
        .array(z.string())
        .describe("Ting de kjøper der til hjemmet jevnlig, som korte varenavn i entall/ubestemt: «brød», «kaffebønner». Tom hvis ingenting."),
      kategori: z.enum(ALL_CATEGORIES as [string, ...string[]]).nullable().describe("Budsjettkategori for butikken ut fra svaret, eller null hvis uklart"),
    }),
  ),
});

const ANSWER_GUIDE = `Du tolker familiens svar om hva de kjøper i ulike butikker.
- «varer»: ting til hjemmet de kjøper der jevnlig. «Kaffe og mat ute» betyr ingen varer. «Ingenting fast» betyr ingen varer.
- «kategori»: brød, kaffebønner, kjøtt og fisk til hjemmet er Dagligvarer. Mat og drikke på stedet er «Spise ute og takeaway».
  Vin og øl fra Vinmonopolet er «Fritid og reise». Apotek er «Helse og velvære». Barneting er «Barn».`;

/** Saves the answers: what they buy where (for "Snart tomt") and the shop's budget category. */
export async function saveShopAnswers(admin: SupabaseClient, ctx: { householdId: string; userId: string }, answers: ShopAnswer[]) {
  const given = answers.filter((a) => a.svar.trim());
  let interpreted: z.infer<typeof AnswerSchema>["butikker"] = [];
  if (given.length && hasAnthropicKey()) {
    const { client, record } = await aiSession(admin, { ...ctx, feature: "butikker" });
    const response = await client.messages.parse({
      model: AI_MODEL_LIGHT,
      max_tokens: 2000,
      system: ANSWER_GUIDE,
      messages: [
        {
          role: "user",
          content: JSON.stringify(given.map((a) => ({ merchant_key: a.merchant_key, butikk: a.butikk, sporsmal: a.sporsmal, svar: a.svar }))),
        },
      ],
      output_config: { format: zodOutputFormat(AnswerSchema) },
    });
    await record(response.usage, response.model);
    interpreted = response.parsed_output?.butikker ?? [];
  }

  // Every shop that was asked about is remembered, also when it was skipped, so it isn't asked again.
  await admin.from("bank_shop_notes").upsert(
    answers.map((a) => ({
      household_id: ctx.householdId,
      merchant_key: a.merchant_key.slice(0, 100),
      label: a.butikk.slice(0, 60),
      answer: a.svar.trim().slice(0, 300) || null,
      asked_at: new Date().toISOString(),
    })),
  );

  const learned: string[] = [];
  for (const shop of interpreted) {
    const asked = answers.find((a) => a.merchant_key === shop.merchant_key);
    if (!asked) continue;
    if (shop.kategori) {
      await admin
        .from("bank_merchant_categories")
        .upsert({ household_id: ctx.householdId, merchant_key: shop.merchant_key.slice(0, 100), category: shop.kategori });
    }
    for (const raw of shop.varer.slice(0, 5)) {
      const name = raw.trim().slice(0, 60);
      if (!name) continue;
      const row = { buy_where: "butikk", store: asked.butikk.slice(0, 60), merchant_key: shop.merchant_key.slice(0, 100), learned_from: "bank" };
      const { data: existing } = await admin
        .from("staples")
        .select("id")
        .eq("household_id", ctx.householdId)
        .ilike("name", name.replace(/[%_\\]/g, "\\$&"))
        .maybeSingle();
      if (existing) await admin.from("staples").update(row).eq("id", existing.id);
      else await admin.from("staples").insert({ household_id: ctx.householdId, name, ...row });
      learned.push(`${name} (${asked.butikk})`);
    }
  }
  return learned;
}
