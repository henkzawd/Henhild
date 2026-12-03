import "server-only";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatDay, todayInOslo } from "@/lib/dates";
import { osloParts } from "@/lib/tasks/recurrence";
import { callTool } from "@/lib/mcp/tools";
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
});

/**
 * Natural-language quick add: "melk og bleier, og minn meg på å ringe forsikringen torsdag"
 * becomes shopping items, tasks and wishes, saved through the same tools as the Claude connector.
 */
export async function quickAdd(admin: SupabaseClient, ctx: { householdId: string; userId: string; firstName: string }, text: string) {
  const { client, record } = await aiSession(admin, { householdId: ctx.householdId, userId: ctx.userId, feature: "quick" });
  const { data: people } = await admin.from("profiles").select("display_name").eq("household_id", ctx.householdId);
  const names = (people ?? []).map((p) => (p.display_name as string).split(" ")[0]);
  const now = osloParts(new Date());
  const today = todayInOslo();

  const response = await client.messages.parse({
    model: AI_MODEL_LIGHT,
    max_tokens: 4000,
    system: `Du sorterer det en forelder skriver i en familieapp (Oslo) i handlevarer, oppgaver og ønsker.
I dag er ${formatDay(today, { weekday: "long" })} ${today}, klokka ${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}.
Den som skriver heter ${ctx.firstName}. Familien: ${names.join(", ")} og et lite barn.
«Minn meg på» betyr en oppgave for ${ctx.firstName}. Dager som «torsdag» betyr førstkommende torsdag (i dag hvis det er i dag og ikke for sent).
Ting fra butikken er varer. Ikke finn på noe som ikke står der.`,
    messages: [{ role: "user", content: text }],
    output_config: { format: zodOutputFormat(Schema) },
  });
  await record(response.usage, response.model);
  const out = response.parsed_output;
  if (response.stop_reason === "refusal" || !out) throw new AiUnavailable("Claude forsto ikke helt. Prøv å skrive det litt annerledes.");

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
  return done;
}
