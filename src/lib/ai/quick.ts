import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatDay, todayInOslo } from "@/lib/dates";
import { osloParts } from "@/lib/tasks/recurrence";
import { callTool } from "@/lib/mcp/tools";
import { QUICK_ORDER_COLUMNS, type QuickOrder } from "@/lib/shopping/quick-orders";
import {
  addLocalEvent,
  changeContext,
  describeContext,
  hideEvent,
  moveTask,
  questionFacts,
  removeDinner,
  removeItems,
  removeTasks,
  swapDinner,
  mayAsk,
} from "@/lib/quick/changes";
import { saveUndo, takeSnapshot } from "@/lib/quick/undo";
import { ImportFailed, importRecipe } from "@/lib/recipes/import-server";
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
  oppskrifter: z.array(z.string()).describe("Lenker (https://…) til oppskrifter som skal legges til blant oppskriftene, nøyaktig slik de står"),
  faste: z.array(
    z.object({
      navn: z.string().describe("F.eks. «Grønn smoothie», «Bananpannekaker»"),
      porsjoner: z.number().describe("Antall porsjoner ingrediensene under er for"),
      ingredienser: z.array(z.string()).describe("Det som skal på handlelisten, mengde først, allerede skalert til porsjonene"),
      lagre: z.boolean().describe("true for en ny rett, eller når de sier at endringen skal gjelde fra nå av"),
    }),
  ).describe("Faste bestillinger: ting som ikke er middag"),
  fjern_varer: z.array(z.string()).describe("id-er fra handlelisten som skal bort"),
  bytt_varer: z.array(z.object({ fra_id: z.string(), til: z.string().describe("Ny vare, mengde først") })),
  fjern_middager: z.array(z.string()).describe("Datoer (ÅÅÅÅ-MM-DD) der middagen skal fjernes fra planen"),
  bytt_middager: z.array(
    z.object({
      dato: z.string(),
      oppskrift_id: z.string().nullable().describe("Ny rett fra oppskriftene, eller null"),
      tittel: z.string().nullable().describe("Ny rett som fritekst når den ikke finnes blant oppskriftene, f.eks. «Fiskepinner og potetmos»"),
      bytt_med_dato: z.string().nullable().describe("Når to dager skal bytte middag med hverandre"),
      voksne: z.number().int().nullable(),
      barn: z.number().int().nullable(),
    }),
  ),
  fjern_oppgaver: z.array(z.string()).describe("id-er på oppgaver som skal slettes"),
  flytt_oppgaver: z.array(z.object({ id: z.string(), forfall: z.string().describe("«ÅÅÅÅ-MM-DD TT:MM»") })),
  fjern_avtaler: z.array(z.object({ dato: z.string(), tittel: z.string().describe("Nøyaktig tittel fra kalenderen") })),
  nye_avtaler: z.array(
    z.object({
      dato: z.string(),
      til_dato: z.string().nullable().describe("Siste dag for planer over flere dager, ellers null"),
      tid: z.string().nullable().describe("«TT:MM» eller null"),
      tittel: z.string().describe("Kort, f.eks. «Julebord», «Henrik på tur»"),
      hvem: z.string().nullable().describe("Fornavn på den det gjelder, eller null for den som skriver"),
    }),
  ).describe("Planer de forteller om, f.eks. «jeg er på julebord fredag»"),
  svar: z.string().nullable().describe("Svar når de spør om noe, kort og konkret, ut fra oversikten. Ellers null."),
  sporsmal: z.array(
    z.object({
      sporsmal: z.string().describe("Kort, f.eks. «Hvor mange porsjoner?»"),
      alternativer: z.array(z.string()).describe("2–5 korte svaralternativer"),
    }),
  ).describe("Bare når et svar tydelig endrer resultatet og ikke kan antas. Når du spør, er alle de andre listene tomme."),
});

// Every list may be left out by Claude; an empty one means nothing to do.
export const quickToolSchema = (() => {
  const json = z.toJSONSchema(Schema) as Record<string, unknown>;
  delete json.$schema;
  return json as { type: "object"; [key: string]: unknown };
})();

/** Fills in what Claude left out (a missing list = empty, a missing field = null), so the answer still passes the check. */
function withDefaults(input: unknown, shape: z.ZodRawShape = Schema.shape): Record<string, unknown> {
  const obj = input && typeof input === "object" ? { ...(input as Record<string, unknown>) } : {};
  for (const [key, field] of Object.entries(shape)) {
    const value = obj[key];
    if (field instanceof z.ZodArray) {
      const element = field.element;
      const list = Array.isArray(value) ? value : [];
      obj[key] = element instanceof z.ZodObject ? list.map((v) => withDefaults(v, element.shape)) : list;
    } else if (value === undefined) obj[key] = null;
  }
  return obj;
}

export type QuickQuestion = { sporsmal: string; alternativer: string[] };
export type QuickAnswer = { sporsmal: string; svar: string };
/** A question after something was done, where each choice is a new instruction for the box (null = do nothing). */
export type FollowUp = { sporsmal: string; valg: { label: string; tekst: string | null; lagre?: SaveOrder }[] };
/** A new fast order the family can choose to keep ("Grønn smoothie" with its ingredients). */
export type SaveOrder = { navn: string; porsjoner: number; ingredienser: string[] };

/**
 * Natural-language quick add: "melk og bleier, og minn meg på å ringe forsikringen torsdag"
 * becomes shopping items, tasks and wishes, saved through the same tools as the Claude connector.
 */
export async function quickAdd(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string; firstName: string },
  text: string,
  answers: QuickAnswer[] = [],
): Promise<
  { done: string[]; followUp: FollowUp | null; answer: string | null; undoId: string | null; questions?: undefined } | { questions: QuickQuestion[]; done?: undefined }
> {
  const now = osloParts(new Date());
  const today = todayInOslo();
  const changeCtx = { admin, householdId: ctx.householdId, userId: ctx.userId };
  // Everything at once, and without waiting for a slow calendar: someone is looking at the box.
  const [{ client, record }, { data: people }, { data: saved }, { facts, extra }] = await Promise.all([
    aiSession(admin, { householdId: ctx.householdId, userId: ctx.userId, feature: "quick" }),
    admin.from("profiles").select("id, display_name").eq("household_id", ctx.householdId),
    admin.from("quick_orders").select(QUICK_ORDER_COLUMNS).eq("household_id", ctx.householdId).order("name"),
    changeContext(changeCtx, today, { quickly: true }).then(async (facts) => ({
      facts,
      extra: mayAsk([text, ...answers.map((a) => a.svar)].join(" ")) ? await questionFacts(changeCtx, facts, today) : "",
    })),
  ]);
  const names = (people ?? []).map((p) => (p.display_name as string).split(" ")[0]);
  const orders = (saved ?? []) as QuickOrder[];

  const response = await client.messages.create({
    model: AI_MODEL_LIGHT,
    max_tokens: 8000,
    system: `Du gjør om det en forelder skriver i en familieapp (Oslo) til handlinger: legge til, fjerne og bytte varer, oppgaver, ønsker, middager og kalenderavtaler.
I dag er ${formatDay(today, { weekday: "long" })} ${today}, klokka ${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}.
Svar alltid ved å kalle verktøyet «handlinger» én gang, med tomme lister for det som ikke skal gjøres.
Den som skriver heter ${ctx.firstName}. Familien: ${names.join(", ")} og et lite barn.
«Minn meg på» betyr en oppgave for ${ctx.firstName}. Dager som «torsdag» betyr førstkommende torsdag (i dag hvis det er i dag og ikke for sent).
Ting fra butikken er varer. Ikke finn på noe som ikke står der.
Teksten er ofte diktert med tale, så den kan mangle tegnsetting og ha feilhørte ord: tolk det som er mest sannsynlig ment.
Ombestemmer de seg underveis («melk, nei forresten havremelk», «fredag, eller nei, lørdag», «glem det med egg»), gjelder bare det siste. Ta ikke med det de trakk tilbake.

Faste bestillinger er ting som ikke er middag, men som de lager ofte (smoothie, bananpannekaker, grøt, matpakke, bakst).
Lagrede faste bestillinger: ${orders.length ? JSON.stringify(orders.map((o) => ({ navn: o.name, porsjoner: Number(o.servings), ingredienser: o.ingredients, notat: o.note }))) : "ingen ennå"}.
- Ber de om en av dem, legg den i «faste» med ingrediensene skalert til porsjonene de ber om (ellers det lagrede antallet). Navnet kan være omtrentlig («smoothie» = «Grønn smoothie» hvis det er den eneste).
- Er retten ny, lag en vanlig, barnevennlig variant og sett lagre=true, så huskes den til neste gang.
- En endring for denne gangen («uten spinat i dag») endrer bare denne bestillingen. Sier de «alltid» eller «fra nå», sett lagre=true.
- Ikke ta med vann, salt og pepper.
- Beskrivelser av mengde eller utstyr («stor mengde», «nok til å fylle en 2 l blender», «til helgen») er ikke varer: bruk dem til å velge porsjoner og mengder.
- Lister de opp ingredienser selv («grønn smoothie: spinat, eple, mango»), bruk dem som ingrediensene i bestillingen.

De kan også fjerne og bytte ting. Bruk id-er og datoer fra oversikten under, og bare det som tydelig er ment:
- «fjern melk» / «vi har egg» → fjern_varer. «bytt melk med havremelk» → bytt_varer.
- «fjern middag fredag», «fjern tacoen» → fjern_middager (varene til middagen fjernes da også fra handlelisten automatisk).
- «bytt middag tirsdag og torsdag» → bytt_middager med bytt_med_dato. «bytt fredag til pizza» / «noe raskere på onsdag» → bytt_middager med en rett fra oppskriftene (helst) eller fritekst. Ber de deg velge, velg noe som passer dagen og ikke allerede står i planen.
- Rester («vi har rester av lasagne», «nok lasagne til i morgen») → bytt_middager for dagen de mener (ellers i morgen) med tittel «Rester: lasagne» og samme antall personer.
  Middagen som byttes ut, flyttes til første dag uten middag senere samme uke (en ekstra bytt_middager med samme oppskrift_id/tittel); finnes ingen ledig dag, fjernes den bare.
  Varene til middagen som forsvant, tas da automatisk av handlelisten. Rester av en ingrediens («halv pakke kjøttdeig igjen») er ikke rester av middag: foreslå heller i «svar» en rett fra oppskriftene som bruker den.
- «fjern oppgaven om forsikring» → fjern_oppgaver. «flytt støvsuging til lørdag» → flytt_oppgaver (behold klokkeslettet hvis ikke nytt er nevnt).
- «fjern julebord fredag», «D&D er avlyst» → fjern_avtaler med nøyaktig dato og tittel. Appen skjuler den bare i appen; selve kalenderen endres ikke.
- «bytt» om en avtale (f.eks. «julebordet er flyttet til lørdag») kan ikke gjøres her: fjern den gamle, og nevn ikke noe mer.

Lenker til oppskrifter («legg til oppskrift https://…», «lagre denne: https://…», en lenke til en matblogg) → oppskrifter. Lenker til ting de vil kjøpe er ønsker.

Planer de forteller om («jeg er på julebord fredag», «Kari er bortreist til søndag») → nye_avtaler. De lagres bare i appen og brukes når middager planlegges.

Spør de om noe («hva er til middag i morgen?», «hva mangler til tacoen?», «hvor mye har vi brukt på mat?»), svar i «svar» ut fra oversikten.
Hva de har hjemme vet du ikke; si heller hva som står på handlelisten og hva oppskriften trenger. Ikke gjør endringer når de bare spør.

Still spørsmål bare når det er gunstig: når svaret tydelig endrer resultatet og ikke kan antas, f.eks. antall porsjoner for noe nytt, hva som skal i en ny rett med flere vanlige varianter, eller hvilken av to like ting som skal fjernes. Høyst 3 spørsmål. Spør aldri om noe som er lagret eller nevnt.

Oversikt nå:
${describeContext(facts, today)}
${extra}`,
    messages: [
      {
        role: "user",
        content: answers.length
          ? `${text}\n\nSvar på spørsmålene dine:\n${answers.map((a) => `- ${a.sporsmal} ${a.svar}`).join("\n")}\n\nIkke still flere spørsmål nå.`
          : text,
      },
    ],
    // A tool instead of a fixed answer format: the schema has grown too large for that (Claude refuses it).
    tools: [{ name: "handlinger", description: "Det appen skal gjøre ut fra beskjeden. Kall alltid dette verktøyet, én gang.", input_schema: quickToolSchema }],
    tool_choice: { type: "auto" },
  });
  await record(response.usage, response.model);
  const call = response.content.find((b) => b.type === "tool_use" && b.name === "handlinger");
  const parsed = call && call.type === "tool_use" ? Schema.safeParse(withDefaults(call.input)) : null;
  const out = parsed?.success ? parsed.data : null;
  if (response.stop_reason === "refusal" || !out) throw new AiUnavailable("Claude forsto ikke helt. Prøv å skrive det litt annerledes.");

  if (out.sporsmal.length && !answers.length) return { questions: out.sporsmal.slice(0, 3) };

  // A copy of how things are now, so the change can be undone. Not needed when they only asked something.
  // New recipes are not part of the undo; they can be removed from the recipe itself.
  const changes = Object.entries(out).some(([k, v]) => !["svar", "sporsmal", "oppskrifter"].includes(k) && Array.isArray(v) && v.length > 0);
  const snapshot = changes ? await takeSnapshot(admin, ctx.householdId, today).catch(() => null) : null;

  const toolCtx = { admin, householdId: ctx.householdId, userId: ctx.userId };
  const done: string[] = [];
  let followUp: FollowUp | null = null;
  const weekday = (d: string) => formatDay(d, { weekday: "long" });

  // Removals and swaps first, so "bytt melk med havremelk" ends with havremelk on the list.
  const removed = await removeItems(changeCtx, facts, [...out.fjern_varer, ...out.bytt_varer.map((b) => b.fra_id)]);
  if (removed.length) done.push(`fjernet ${list(removed)} fra handlelisten`);
  const replacements = out.bytt_varer.map((b) => b.til).filter(Boolean);
  if (replacements.length) {
    const res = await callTool(toolCtx, "legg_til_varer", { varer: replacements });
    const added = addedItems(res);
    if (added.ok.length) done.push(`la til ${list(added.ok)}`);
    done.push(...added.problem);
  }
  for (const date of out.fjern_middager) {
    const res = await removeDinner(changeCtx, facts, date);
    if (res) done.push(`fjernet ${res.title} ${weekday(date)}${res.listChanged ? " og varene til den fra handlelisten" : ""}`, ...res.notes.map(asClause));
  }
  for (const swap of out.bytt_middager) {
    const res = await swapDinner(changeCtx, facts, swap);
    if (res) done.push(`${res.text}${res.listChanged ? " (handlelisten er oppdatert)" : ""}`, ...res.notes.map(asClause));
  }
  const removedTasks = await removeTasks(changeCtx, facts, out.fjern_oppgaver);
  if (removedTasks.length) done.push(`slettet ${removedTasks.length === 1 ? "oppgaven" : "oppgavene"} ${list(removedTasks.map((t) => `«${t}»`))}`);
  for (const m of out.flytt_oppgaver) {
    try {
      const title = await moveTask(changeCtx, facts, m.id, m.forfall);
      if (title) done.push(`flyttet «${title}» til ${weekday(m.forfall.slice(0, 10))} ${m.forfall.slice(11, 16)}`.trim());
    } catch {
      // A time Claude wrote that we can't read: skip it rather than fail everything.
    }
  }
  for (const a of out.fjern_avtaler) {
    const res = await hideEvent(changeCtx, facts, a.dato, a.tittel);
    if (!res) continue;
    done.push(`skjulte «${res.title}» ${weekday(a.dato)} i appen`);
    if (res.dinner && !followUp) {
      const simple = res.dinner.adults < 2 || /enkel|én voksen|1 voksen/i.test(res.dinner.note ?? "");
      followUp = {
        sporsmal: simple
          ? `${capitalize(weekday(a.dato))} er planlagt som en enkel middag (${res.dinner.title}) fordi «${res.title}» sto i kalenderen. Vil dere endre middagen nå som alle er hjemme?`
          : `«${res.title}» var på kvelden ${weekday(a.dato)}, og middagen er ${res.dinner.title}. Vil dere endre middagen?`,
        valg: [
          { label: "Bytt til vanlig middag for hele familien", tekst: `Bytt middagen ${weekday(a.dato)} ${a.dato} til en vanlig middag for 2 voksne og barnet, gjerne fra oppskriftene` },
          ...(simple ? [{ label: "Behold, men lag til alle", tekst: `Middagen ${a.dato} skal være for 2 voksne og 1 barn, samme rett` }] : []),
          { label: "Behold som den er", tekst: null },
        ],
      };
    } else if (res.evening && !res.dinner && !followUp) {
      followUp = {
        sporsmal: `Det står ingen middag ${weekday(a.dato)}. Vil du at Claude foreslår en?`,
        valg: [
          { label: "Ja, foreslå en", tekst: `Legg inn en middag ${weekday(a.dato)} ${a.dato} for hele familien, fra oppskriftene` },
          { label: "Nei takk", tekst: null },
        ],
      };
    }
  }
  if (out.varer.length) {
    const res = await callTool(toolCtx, "legg_til_varer", { varer: out.varer });
    const added = addedItems(res);
    if (added.ok.length) done.push(`la ${added.ok.length} ${added.ok.length === 1 ? "vare" : "varer"} på handlelisten`);
    done.push(...added.problem);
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
    if (!res.isError) done.push(`laget oppgaven «${t.tittel}»${t.forfall ? ` (${t.forfall.replace(/^\d{4}-(\d{2})-(\d{2})/, "$2.$1")})` : ""}`);
  }
  for (const w of out.onsker) {
    const res = await callTool(toolCtx, "legg_til_onske", { tittel: w });
    if (!res.isError) done.push(`la «${w}» på ønskelisten`);
  }
  for (const f of out.faste) {
    if (f.ingredienser.length) {
      const res = await callTool(toolCtx, "legg_til_varer", { varer: f.ingredienser });
      const added = addedItems(res);
      done.push(...added.problem);
      if (added.ok.length) done.push(`la ingrediensene til ${f.navn.toLowerCase()} (${f.porsjoner} ${f.porsjoner === 1 ? "porsjon" : "porsjoner"})`);
    }
    if (f.lagre && f.ingredienser.length) {
      const existing = orders.find((o) => o.name.toLowerCase() === f.navn.trim().toLowerCase());
      const row = { name: f.navn.trim().slice(0, 80), servings: f.porsjoner > 0 ? f.porsjoner : 1, ingredients: f.ingredienser.slice(0, 40) };
      if (existing) {
        // They asked for the change to last ("alltid uten spinat"): update it right away.
        const { error } = await admin.from("quick_orders").update(row).eq("id", existing.id);
        if (!error) done.push(`oppdaterte «${row.name}» som fast bestilling`);
      } else if (!followUp) {
        // Something new: ask before keeping it, so the box doesn't fill up with one-offs.
        followUp = {
          sporsmal: `Lagre «${row.name}» som fast bestilling? Neste gang holder det å skrive «${row.name.toLowerCase()}». Varer: ${list(row.ingredients)}.`,
          valg: [
            { label: "Ja, lagre", tekst: null, lagre: { navn: row.name, porsjoner: row.servings, ingredienser: row.ingredients } },
            { label: "Nei takk", tekst: null },
          ],
        };
      }
    }
  }
  const firsts = (people ?? []).map((p) => ({ id: p.id as string, first: (p.display_name as string).split(" ")[0] }));
  for (const e of out.nye_avtaler) {
    const res = await addLocalEvent(changeCtx, facts, e, firsts, ctx.firstName);
    if (!res) continue;
    done.push(`noterte «${res.title}» ${weekday(e.dato)}${res.person && res.person !== ctx.firstName ? ` for ${res.person}` : ""}`);
    if (res.dinner && !followUp) {
      followUp = {
        sporsmal: `${capitalize(weekday(e.dato))} er det ${res.dinner.title} til middag. Skal middagen endres når ${res.person && res.person !== ctx.firstName ? res.person : "du"} er borte?`,
        valg: [
          {
            label: "Enkel middag for 1 voksen og barnet",
            tekst: `Bytt middagen ${weekday(e.dato)} ${e.dato} til en enkel middag for 1 voksen og 1 barn (gjerne ferdigmat: fiskegrateng, fiskepinner, fiskekaker eller rester)`,
          },
          { label: "Samme rett, bare mindre", tekst: `Middagen ${e.dato} skal være for 1 voksen og 1 barn, samme rett` },
          { label: "Behold som den er", tekst: null },
        ],
      };
    }
  }

  const undoId = snapshot && done.length ? await saveUndo(admin, ctx, snapshot, done.join(", ")) : null;

  // Last, after the undo is saved: reading a recipe page takes a while, and the other phone may be in use meanwhile.
  for (const url of out.oppskrifter.slice(0, 3)) {
    const res = await addRecipeFromLink(admin, ctx, url);
    done.push(res);
  }
  return { done, followUp, answer: out.svar?.trim() || null, undoId };
}

/** What "legg_til_varer" really saved, and a line about anything it didn't. */
function addedItems(res: Awaited<ReturnType<typeof callTool>>): { ok: string[]; problem: string[] } {
  if (res.isError) return { ok: [], problem: ["fikk ikke lagt varene på handlelisten, prøv igjen"] };
  const out = JSON.parse(res.content[0].text) as { lagt_til: string[]; ikke_lagret?: string[] };
  return { ok: out.lagt_til, problem: out.ikke_lagret?.length ? [`fikk ikke lagt til ${list(out.ikke_lagret)}, prøv igjen`] : [] };
}

/** Saves a recipe from a link and says how it went, in words for the box. */
export async function addRecipeFromLink(admin: SupabaseClient, ctx: { householdId: string; userId: string }, url: string) {
  try {
    const recipe = await importRecipe(admin, ctx, url.trim().replace(/[.,;:!?)»"']+$/, ""));
    return `la til oppskriften «${recipe.title}» under Mat → Oppskrifter`;
  } catch (err) {
    if (err instanceof ImportFailed || err instanceof AiUnavailable) {
      const reason = err.message.split(/\.\s/)[0].replace(/\.$/, "");
      return `klarte ikke å legge til oppskriften (${reason.charAt(0).toLowerCase()}${reason.slice(1)})`;
    }
    return "klarte ikke å legge til oppskriften akkurat nå";
  }
}

/** "Torsdag er ledig nå." as part of a longer sentence. */
const asClause = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1).replace(/\.$/, "")}`;
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} og ${xs[xs.length - 1]}` : xs[0]);
