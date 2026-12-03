import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { looksLikeSubscription, type MerchantSummary } from "@/lib/bank/csv";
import type { Billing } from "@/lib/subscriptions";
import { AI_MODEL } from "./config";
import { aiSession } from "./run";

export type SubscriptionCandidate = {
  name: string;
  amount_nok: number;
  billing: Billing;
  category: string | null;
  last_charged: string | null;
  confidence: "høy" | "middels" | "lav";
  comment: string | null;
};
export type FrequentExpense = { name: string; category: string | null; count: number; total_nok: number; per_month_nok: number; comment: string | null };
export type BankAnalysis = {
  summary: string;
  subscriptions: SubscriptionCandidate[];
  frequent: FrequentExpense[];
  by: "claude" | "app";
};

const Schema = z.object({
  oppsummering: z.string().describe("2–4 korte setninger på norsk: hva pengene går til, og 1–2 konkrete tips."),
  abonnementer: z.array(
    z.object({
      navn: z.string().describe("Pent navn, f.eks. «Netflix», «SATS», «Bilforsikring (Gjensidige)»"),
      belop_nok: z.number(),
      hyppighet: z.enum(["week", "month", "quarter", "halfyear", "year"]),
      kategori: z.string().nullable().describe("F.eks. Strømming, Trening, Forsikring, Mobil og internett, Lagring, Medlemskap"),
      sist_trukket: z.string().nullable().describe("ÅÅÅÅ-MM-DD"),
      sikkerhet: z.enum(["høy", "middels", "lav"]),
      kommentar: z.string().nullable().describe("Kort, f.eks. «Prisen økte i oktober» eller «Dere har to strømmetjenester med mye av det samme»"),
    }),
  ),
  hyppige_utgifter: z.array(
    z.object({
      navn: z.string().describe("Samlet gruppe, f.eks. «Takeaway (Wolt, Foodora)», «Dagligvarer», «Kaffe ute»"),
      kategori: z.string().nullable(),
      antall: z.number().int(),
      totalt_nok: z.number(),
      per_maned_nok: z.number(),
      kommentar: z.string().nullable(),
    }),
  ),
});

const GUIDE = `Du hjelper en familie i Oslo (2 voksne, 1 lite barn) med å få oversikt over faste kostnader.
Du får et sammendrag av utgifter fra en kontoutskrift, gruppert per mottaker (ikke enkelttransaksjoner).
- Finn abonnementer og faste trekk: strømming, apper, lagring, trening, mobil/internett, forsikring, medlemskap,
  aviser, barnehage, lån/husleie er IKKE abonnementer (utelat lån, husleie, overføringer mellom egne kontoer og sparing).
- Et abonnement trekkes som regel med likt (eller nesten likt) beløp med jevne mellomrom. Ett enkelt trekk kan også være et
  årsabonnement hvis mottakeren tydelig er det (f.eks. «Apple One årlig», forsikring). Sett sikkerhet etter hvor sikker du er.
- Slå sammen varianter av samme mottaker. Ikke ta med abonnementer familien allerede har registrert.
- Hyppige utgifter: de 5–8 viktigste gruppene av ting de kjøper ofte (dagligvarer, takeaway, kaffe, transport, netthandel ...).
  per_maned_nok = totalt / antall måneder i perioden.
- Skriv kort og vennlig, uten moralisering.`;

/** Simple guesses used when Claude isn't switched on. */
export function analyzeWithoutClaude(merchants: MerchantSummary[], months: number): BankAnalysis {
  const subscriptions = merchants
    .map((m) => ({ m, billing: looksLikeSubscription(m) }))
    .filter((x): x is { m: MerchantSummary; billing: NonNullable<typeof x.billing> } => x.billing !== null)
    .map(({ m, billing }) => ({
      name: m.example.slice(0, 60),
      amount_nok: m.amounts[m.amounts.length - 1],
      billing,
      category: null,
      last_charged: m.dates[m.dates.length - 1],
      confidence: "middels" as const,
      comment: null,
    }));
  const frequent = merchants
    .filter((m) => m.count >= 4)
    .sort((a, b) => b.total - a.total)
    .slice(0, 8)
    .map((m) => ({
      name: m.example.slice(0, 60),
      category: null,
      count: m.count,
      total_nok: m.total,
      per_month_nok: Math.round(m.total / Math.max(1, months)),
      comment: null,
    }));
  return {
    summary: "Dette er en enkel gjennomgang uten Claude. Slå på Claude i appen for bedre navn, kategorier og tips.",
    subscriptions,
    frequent,
    by: "app",
  };
}

export async function analyzeWithClaude(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string },
  merchants: MerchantSummary[],
  period: { from: string; to: string; months: number },
  existing: string[],
): Promise<BankAnalysis> {
  const { client, record } = await aiSession(admin, { ...ctx, feature: "bank" });
  const rows = merchants.slice(0, 200).map((m) => ({
    mottaker: m.example.slice(0, 80),
    antall: m.count,
    totalt: m.total,
    belop: m.amounts.slice(-12),
    datoer: m.dates.length > 6 ? [...m.dates.slice(0, 2), "…", ...m.dates.slice(-3)] : m.dates,
    vanlig_avstand_dager: m.typicalGapDays,
    likt_belop: m.stableAmount,
  }));

  const response = await client.messages.parse({
    model: AI_MODEL,
    max_tokens: 16000,
    system: GUIDE,
    messages: [
      {
        role: "user",
        content: [
          `Periode: ${period.from} til ${period.to} (ca. ${period.months} måneder).`,
          existing.length ? `Allerede registrerte abonnementer: ${existing.join(", ")}` : "Ingen abonnementer er registrert ennå.",
          `Utgifter per mottaker (største først):\n${JSON.stringify(rows)}`,
        ].join("\n\n"),
      },
    ],
    output_config: { format: zodOutputFormat(Schema) },
  });
  await record(response.usage, response.model);
  const out = response.parsed_output;
  if (response.stop_reason === "refusal" || !out) {
    return analyzeWithoutClaude(merchants, period.months);
  }
  return {
    summary: out.oppsummering,
    subscriptions: out.abonnementer.map((s) => ({
      name: s.navn,
      amount_nok: s.belop_nok,
      billing: s.hyppighet,
      category: s.kategori,
      last_charged: s.sist_trukket,
      confidence: s.sikkerhet,
      comment: s.kommentar,
    })),
    frequent: out.hyppige_utgifter.map((f) => ({
      name: f.navn,
      category: f.kategori,
      count: f.antall,
      total_nok: f.totalt_nok,
      per_month_nok: f.per_maned_nok,
      comment: f.kommentar,
    })),
    by: "claude",
  };
}
