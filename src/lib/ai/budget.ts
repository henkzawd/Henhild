import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadBudget, monthIncome } from "@/lib/budget/server";
import { AI_MODEL } from "./config";
import { AiUnavailable, aiSession } from "./run";

const Schema = z.object({
  oppsummering: z.string().describe("2–4 korte setninger: hvordan det går mot sparemålet, og hva som skiller seg ut."),
  tiltak: z.array(
    z.object({
      tiltak: z.string().describe("Konkret, f.eks. «Si opp Viaplay – dere ser mest på Netflix»"),
      sparer_per_maned: z.number().describe("Anslått innsparing i kroner per måned"),
      innsats: z.enum(["lett", "middels", "krevende"]),
      begrunnelse: z.string().describe("Én setning med tallene det bygger på"),
    }),
  ).describe("Prioritert: mest innsparing for minst innsats først. 3–8 tiltak."),
  svar: z.string().nullable().describe("Svar på spørsmålet deres, hvis de stilte et"),
});
export type BudgetAdvice = z.infer<typeof Schema>;

/** A prioritised list of what could change to reach the savings goal, from the last months of bank data. */
export async function budgetAdvice(admin: SupabaseClient, ctx: { householdId: string; userId: string }, question: string): Promise<BudgetAdvice> {
  const budget = await loadBudget(admin, ctx.householdId);
  const months = budget.months.slice(0, 4);
  if (!months.length) throw new AiUnavailable("Last opp minst én kontoutskrift først.");
  const { client, record } = await aiSession(admin, { ...ctx, feature: "budget" });

  const lines = months.map((m) => ({
    maned: m.month,
    inntekt: monthIncome(budget, m),
    brukt: Math.round(m.spent),
    per_kategori: Object.fromEntries(Object.entries(m.byCategory).map(([k, v]) => [k, Math.round(v)])),
    storste_mottakere: Object.fromEntries(
      Object.entries(m.merchants).map(([k, list]) => [k, list.slice(0, 6).map((x) => `${x.example} (${x.count} ganger, ${Math.round(x.total)} kr)`)]),
    ),
  }));

  const response = await client.messages.parse({
    model: AI_MODEL,
    max_tokens: 8000,
    system: `Du er en nøktern og vennlig økonomirådgiver for en familie i Oslo (2 voksne, 1 lite barn).
Du får månedstall fra kontoutskriftene deres, inntekt, sparemål, egne grenser per kategori og abonnementene deres.
- Sammenlign med grensene og sparemålet, og si konkret hvor mye de er over eller under.
- Lag en prioritert liste over tiltak: mest effekt for minst innsats først. Bruk tallene, ikke generelle råd.
- Vær realistisk om dagligvarer for en barnefamilie, og ikke moraliser. Svar på norsk.
- Den siste måneden kan være ufullstendig hvis den ikke er over.`,
    messages: [
      {
        role: "user",
        content: [
          `Inntekt per måned (etter skatt): ${budget.settings.income_nok ?? "ikke oppgitt – bruker det som kom inn på konto"}`,
          `Ønsker å gå i pluss med: ${budget.settings.savings_goal_nok ?? "ikke oppgitt"} kr per måned`,
          `Egne grenser per måned: ${JSON.stringify(budget.settings.limits)}`,
          `Registrerte abonnementer (kr per måned): ${budget.subscriptions.map((s) => `${s.name} ${s.perMonth}`).join(", ") || "ingen"}`,
          `Måneder (nyeste først):\n${JSON.stringify(lines)}`,
          question.trim() ? `Spørsmål fra dem: ${question.trim().slice(0, 500)}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
    output_config: { format: zodOutputFormat(Schema) },
  });
  await record(response.usage, response.model);
  if (response.stop_reason === "refusal" || !response.parsed_output) throw new AiUnavailable("Claude klarte ikke å gi råd denne gangen. Prøv igjen.");
  return response.parsed_output;
}
