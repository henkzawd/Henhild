import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatDay, todayInOslo } from "@/lib/dates";
import { osloParts } from "@/lib/tasks/recurrence";
import { callTool } from "@/lib/mcp/tools";
import { QUICK_ORDER_COLUMNS, type QuickOrder } from "@/lib/shopping/quick-orders";
import { AI_MODEL_LIGHT } from "./config";
import { AiUnavailable, aiSession } from "./run";

const Schema = z.object({
  varer: z.array(z.string()).describe("Handlevarer med mengde først når den er nevnt, f.eks. «2 avokado», «bleier»"),
  oppgaver: z.array(
    z.object({
      tittel: z.string().describe("Kort, i imperativ, f.eks. «Ringe forsikringen»"),
      forfall: z.string().nullable().describe("«ÅÅÅÅ-MM-DD TT:MM» i norsk tid, eller null. Uten klokkeslett: 18:00 (09:00 for telefonsamtaler/ærend i åpningstid)."),
      gjentakelse: z.enum(["none", "daily", "weekly", "monthly", "yearly", "after_done"]),
      intervall: z.number().int().nullable(),
      ansvarlig: z.string().nullable().describe("Fornavn, «begge» eller null (= den som skriver når det står «meg»)"),
    }),
  ),
  onsker: z.array(z.string()).describe("Større ting de vurderer å kjøpe, f.eks. «robotstøvsuger»"),
  faste: z.array(
    z.object({
      navn: z.string().describe("F.eks. «Grønn smoothie», «Bananpannekaker»"),
      porsjoner: z.number().describe("Antall porsjoner ingrediensene under er for"),
      ingredienser: z.array(z.string()).describe("Det som skal på handlelisten, mengde først, allerede skalert til porsjonene"),
      lagre: z.boolean().describe("true for en ny rett, eller når de sier at endringen skal gjelde fra nå av"),
    }),
  ).describe("Faste bestillinger: ting som ikke er middag"),
  sporsmal: z.array(
    z.object({
      sporsmal: z.string().describe("Kort, f.eks. «Hvor mange porsjoner?»"),
      alternativer: z.array(z.string()).describe("2–5 korte svaralternativer"),
    }),
  ).describe("Bare når et svar tydelig endrer hva som skal kjøpes. Når du spør, er alle de andre listene tomme."),
});

export type QuickQuestion = { sporsmal: string; alternativer: string[] };
export type QuickAnswer = { sporsmal: string; svar: string };

/**
 * Natural-language quick add: "melk og bleier, og minn meg på å ringe forsikringen torsdag"
 * becomes shopping items, tasks and wishes, saved through the same tools as the Claude connector.
 */
export async function quickAdd(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string; firstName: string },
  text: string,
  answers: QuickAnswer[] = [],
): Promise<{ done: string[]; questions?: undefined } | { questions: QuickQuestion[]; done?: undefined }> {
  const { client, record } = await aiSession(admin, { householdId: ctx.householdId, userId: ctx.userId, feature: "quick" });
  const { data: people } = await admin.from("profiles").select("display_name").eq("household_id", ctx.householdId);
  const names = (people ?? []).map((p) => (p.display_name as string).split(" ")[0]);
  const { data: saved } = await admin.from("quick_orders").select(QUICK_ORDER_COLUMNS).eq("household_id", ctx.householdId).order("name");
  const orders = (saved ?? []) as QuickOrder[];
  const now = osloParts(new Date());
  const today = todayInOslo();

  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 4000,
    system: `Du sorterer det en forelder skriver i en familieapp (Oslo) i handlevarer, oppgaver og ønsker.
I dag er ${formatDay(today, { weekday: "long" })} ${today}, klokka ${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}.
Den som skriver heter ${ctx.firstName}. Familien: ${names.join(", ")} og et lite barn.
«Minn meg på» betyr en oppgave for ${ctx.firstName}. Dager som «torsdag» betyr førstkommende torsdag (i dag hvis det er i dag og ikke for sent).
Ting fra butikken er varer. Ikke finn på noe som ikke står der.

Faste bestillinger er ting som ikke er middag, men som de lager ofte (smoothie, bananpannekaker, grøt, matpakke, bakst).
Lagrede faste bestillinger: ${orders.length ? JSON.stringify(orders.map((o) => ({ navn: o.name, porsjoner: Number(o.servings), ingredienser: o.ingredients, notat: o.note }))) : "ingen ennå"}.
- Ber de om en av dem, legg den i «faste» med ingrediensene skalert til porsjonene de ber om (ellers det lagrede antallet). Navnet kan være omtrentlig («smoothie» = «Grønn smoothie» hvis det er den eneste).
- Er retten ny, lag en vanlig, barnevennlig variant og sett lagre=true, så huskes den til neste gang.
- En endring for denne gangen («uten spinat i dag») endrer bare denne bestillingen. Sier de «alltid» eller «fra nå», sett lagre=true.
- Ikke ta med vann, salt og pepper.
- Still spørsmål bare når det er gunstig: når svaret tydelig endrer handlelisten og ikke kan antas, f.eks. antall porsjoner for noe nytt, eller hva som skal i en ny rett med flere vanlige varianter. Høyst 3 spørsmål. Spør aldri om noe som er lagret eller nevnt.`,
    messages: [
      {
        role: "user",
        content: answers.length
          ? `${text}\n\nSvar på spørsmålene dine:\n${answers.map((a) => `- ${a.sporsmal} ${a.svar}`).join("\n")}\n\nIkke still flere spørsmål nå.`
          : text,
      },
    ],
    output_config: { format: zodOutputFormat(Schema) },
  });
  await record(response.usage, response.model);
  const out = response.parsed_output;
  if (response.stop_reason === "refusal" || !out) throw new AiUnavailable("Claude forsto ikke helt. Prøv å skrive det litt annerledes.");

  if (out.sporsmal.length && !answers.length) return { questions: out.sporsmal.slice(0, 3) };

  const toolCtx = { admin, householdId: ctx.householdId, userId: ctx.userId };
  const done: string[] = [];
  if (out.varer.length) {
    const res = await callTool(toolCtx, "legg_til_varer", { varer: out.varer });
    if (!res.isError) done.push(`${out.varer.length} ${out.varer.length === 1 ? "vare" : "varer"} på handlelisten`);
  }
  for (const t of out.oppgaver) {
    const ansvarlig = t.ansvarlig === null || /^(meg|jeg)$/i.test(t.ansvarlig) ? ctx.firstName : t.ansvarlig;
    const res = await callTool(toolCtx, "opprett_oppgave", {
      tittel: t.tittel,
      ...(t.forfall ? { forfall: t.forfall } : {}),
      gjentakelse: t.gjentakelse,
      ...(t.intervall ? { intervall: t.intervall } : {}),
      ansvarlig,
    });
    if (!res.isError) done.push(`oppgave «${t.tittel}»${t.forfall ? ` (${t.forfall.replace(/^\d{4}-(\d{2})-(\d{2})/, "$2.$1")})` : ""}`);
  }
  for (const w of out.onsker) {
    const res = await callTool(toolCtx, "legg_til_onske", { tittel: w });
    if (!res.isError) done.push(`«${w}» på ønskelisten`);
  }
  for (const f of out.faste) {
    if (f.ingredienser.length) {
      const res = await callTool(toolCtx, "legg_til_varer", { varer: f.ingredienser });
      if (!res.isError) done.push(`ingrediensene til ${f.navn.toLowerCase()} (${f.porsjoner} ${f.porsjoner === 1 ? "porsjon" : "porsjoner"})`);
    }
    if (f.lagre && f.ingredienser.length) {
      const existing = orders.find((o) => o.name.toLowerCase() === f.navn.trim().toLowerCase());
      const row = { name: f.navn.trim().slice(0, 80), servings: f.porsjoner > 0 ? f.porsjoner : 1, ingredients: f.ingredienser.slice(0, 40) };
      const { error } = existing
        ? await admin.from("quick_orders").update(row).eq("id", existing.id)
        : await admin.from("quick_orders").insert({ ...row, household_id: ctx.householdId, created_by: ctx.userId });
      if (!error) done.push(`${existing ? "oppdaterte" : "lagret"} «${row.name}» som fast bestilling`);
    }
  }
  return { done };
}
