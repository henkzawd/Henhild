import "server-only";
import { formatDay, todayInOslo } from "@/lib/dates";
import {
  addLocalEvent,
  changeContext,
  hideEvent,
  moveTask,
  removeDinner,
  removeItems,
  removeTasks,
  resizeDinner,
  swapDinner,
} from "@/lib/quick/changes";
import { DATE, int, log, str, ToolError, type McpContext, type Tool } from "./common";

/**
 * Changes from the Claude app: the same removals and swaps the quick-add box in the app can do,
 * so the family can say "bytt fredag til pizza" or "fjern melk" in a Claude chat.
 */

const weekday = (d: string) => formatDay(d, { weekday: "long" });
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : []);

function date(v: unknown, field: string) {
  const d = str(v);
  if (!d || !DATE.test(d)) throw new ToolError(`${field} må være ÅÅÅÅ-MM-DD.`);
  return d;
}

async function context(ctx: McpContext) {
  return changeContext(ctx, todayInOslo());
}

/** Dinners that day, so Claude can ask whether the dinner should change when someone is away. */
function dinnerInfo(d: { title: string; adults: number; children: number } | null) {
  return d ? { tittel: d.title, voksne: d.adults, barn: d.children } : null;
}

export const CHANGE_TOOLS: Tool[] = [
  {
    name: "fjern_varer",
    description:
      "Fjerner varer fra handlelisten (f.eks. «vi har egg», «fjern melk»). Bruk navnene slik de står i hent_handleliste. " +
      "For å bytte en vare: fjern den og legg til den nye med legg_til_varer.",
    inputSchema: {
      type: "object",
      properties: { navn: { type: "array", items: { type: "string" }, description: "Varenavn, ett per element." } },
      required: ["navn"],
    },
    run: async (ctx, args) => {
      const names = strings(args.navn);
      if (!names.length) throw new ToolError("Ingen varer oppgitt.");
      const c = await context(ctx);
      const ids: string[] = [];
      const missing: string[] = [];
      for (const name of names) {
        const n = name.toLowerCase();
        const exact = c.items.filter((i) => i.name.toLowerCase() === n);
        const loose = exact.length ? exact : c.items.filter((i) => i.name.toLowerCase().includes(n));
        if (loose.length) ids.push(...loose.map((i) => i.id));
        else missing.push(name);
      }
      const removed = await removeItems(ctx, c, ids);
      if (removed.length) await log(ctx, "removed_items", "shopping_list", null, { items: removed });
      return { fjernet: removed, fant_ikke: missing };
    },
  },
  {
    name: "endre_middag",
    description:
      "Endrer middagen en dag i ukesmenyen, også i en godkjent meny. Handlelisten oppdateres automatisk når menyen er godkjent, men ikke når uka alt er bestilt: legg da det som mangler på listen selv. " +
      "Byttes en rett som lages i stor porsjon, følger dagene med rester etter; se «merknad» i svaret og fortell om det. Bruk én av disse:\n" +
      "- Ny rett: oppskrift_id (fra hent_oppskrifter) eller tittel som fritekst (f.eks. «Pizza», «Fiskepinner og potetmos»).\n" +
      "- Rester: tittel «Rester: lasagne». Flytt gjerne middagen som byttes ut til en ledig dag senere samme uke med et nytt kall.\n" +
      "- Bytte to dager: bytt_med_dato.\n" +
      "- Samme rett for færre/flere: bare voksne og/eller barn (f.eks. voksne=1, barn=1 når én voksen er borte).",
    inputSchema: {
      type: "object",
      properties: {
        dato: { type: "string", description: "ÅÅÅÅ-MM-DD" },
        oppskrift_id: { type: "string" },
        tittel: { type: "string" },
        bytt_med_dato: { type: "string", description: "ÅÅÅÅ-MM-DD. Middagene på de to dagene bytter plass." },
        voksne: { type: "integer", minimum: 0 },
        barn: { type: "integer", minimum: 0 },
      },
      required: ["dato"],
    },
    run: async (ctx, args) => {
      const day = date(args.dato, "dato");
      const other = str(args.bytt_med_dato) ? date(args.bytt_med_dato, "bytt_med_dato") : null;
      const recipeId = str(args.oppskrift_id);
      const title = str(args.tittel);
      const adults = int(args.voksne);
      const children = int(args.barn);
      const c = await context(ctx);
      if (recipeId && !c.recipes.some((r) => r.id === recipeId)) throw new ToolError("Fant ikke oppskriften. Bruk id fra hent_oppskrifter.");

      if (!other && !recipeId && !title) {
        const res = await resizeDinner(ctx, c, day, adults, children);
        if (!res) throw new ToolError(`Det står ingen middag ${weekday(day)} ${day}, eller ingenting å endre.`);
        await log(ctx, "changed_dinner", "meal_plan_entry", null, { date: day, adults: res.adults, children: res.children });
        return { endret: `${res.title} ${weekday(day)} er nå for ${res.adults} voksne og ${res.children} barn`, handleliste_oppdatert: res.listChanged };
      }
      const res = await swapDinner(ctx, c, { dato: day, oppskrift_id: recipeId, tittel: title, bytt_med_dato: other, voksne: adults, barn: children });
      if (!res) throw new ToolError(`Kunne ikke endre middagen ${weekday(day)} ${day}.`);
      await log(ctx, "changed_dinner", "meal_plan_entry", null, { date: day, change: res.text });
      return { endret: res.text, handleliste_oppdatert: res.listChanged, merknad: res.notes };
    },
  },
  {
    name: "fjern_middag",
    description: "Fjerner middagen en dag fra ukesmenyen. Varene til den tas av handlelisten hvis menyen var godkjent.",
    inputSchema: { type: "object", properties: { dato: { type: "string", description: "ÅÅÅÅ-MM-DD" } }, required: ["dato"] },
    run: async (ctx, args) => {
      const day = date(args.dato, "dato");
      const res = await removeDinner(ctx, await context(ctx), day);
      if (!res) throw new ToolError(`Det står ingen middag ${weekday(day)} ${day}.`);
      await log(ctx, "removed_dinner", "meal_plan_entry", null, { date: day, title: res.title });
      return { fjernet: `${res.title} ${weekday(day)}`, handleliste_oppdatert: res.listChanged, merknad: res.notes };
    },
  },
  {
    name: "flytt_oppgave",
    description: "Flytter en åpen oppgave til et nytt tidspunkt. Bruk id fra hent_oppgaver.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, forfall: { type: "string", description: "«ÅÅÅÅ-MM-DD TT:MM» i norsk tid. Behold klokkeslettet hvis ikke noe nytt er nevnt." } },
      required: ["id", "forfall"],
    },
    run: async (ctx, args) => {
      const id = str(args.id);
      const when = str(args.forfall);
      if (!id || !when) throw new ToolError("Oppgi id og forfall.");
      const title = await moveTask(ctx, await context(ctx), id, when);
      if (!title) throw new ToolError("Fant ikke oppgaven. Bruk id fra hent_oppgaver.");
      await log(ctx, "moved_task", "task", id, { title, due: when });
      return { flyttet: title, til: when };
    },
  },
  {
    name: "slett_oppgave",
    description: "Sletter åpne oppgaver helt (ikke det samme som å fullføre dem). Bruk id fra hent_oppgaver.",
    inputSchema: { type: "object", properties: { id: { type: "array", items: { type: "string" } } }, required: ["id"] },
    run: async (ctx, args) => {
      const ids = strings(args.id);
      if (!ids.length) throw new ToolError("Oppgi minst én id.");
      const removed = await removeTasks(ctx, await context(ctx), ids);
      if (!removed.length) throw new ToolError("Fant ingen av oppgavene. Bruk id fra hent_oppgaver.");
      await log(ctx, "deleted_tasks", "task", null, { titles: removed });
      return { slettet: removed };
    },
  },
  {
    name: "legg_til_plan",
    description:
      "Noterer en plan eller et fravær i appen (f.eks. «Henrik på julebord fredag», «Kari bortreist til søndag»). Lagres bare i appen, " +
      "ikke i familiens kalender, og brukes når middager planlegges. Er det en kveldsplan og det står en middag den dagen, " +
      "returneres middagen: spør da om den skal bli enklere eller for færre (endre_middag).",
    inputSchema: {
      type: "object",
      properties: {
        dato: { type: "string", description: "ÅÅÅÅ-MM-DD" },
        til_dato: { type: "string", description: "Siste dag for planer over flere dager." },
        tid: { type: "string", description: "«TT:MM», utelat for hele dagen." },
        tittel: { type: "string", description: "Kort, f.eks. «Julebord»." },
        hvem: { type: "string", description: "Fornavn på den det gjelder. Utelat for den som er koblet til." },
      },
      required: ["dato", "tittel"],
    },
    run: async (ctx, args) => {
      const day = date(args.dato, "dato");
      const title = str(args.tittel);
      if (!title) throw new ToolError("Planen trenger en tittel.");
      const { data: people } = await ctx.admin.from("profiles").select("id, display_name").eq("household_id", ctx.householdId);
      const firsts = (people ?? []).map((p) => ({ id: p.id as string, first: (p.display_name as string).split(" ")[0] }));
      const me = firsts.find((p) => p.id === ctx.userId)?.first ?? "";
      const c = await context(ctx);
      const res = await addLocalEvent(ctx, c, { dato: day, til_dato: str(args.til_dato), tid: str(args.tid), tittel: title, hvem: str(args.hvem) }, firsts, me);
      if (!res) throw new ToolError("Kunne ikke lagre planen.");
      await log(ctx, "added_plan", "calendar_local_event", null, { date: day, title });
      return { lagret: `${res.title} ${weekday(day)}`, hvem: res.person, middag_den_dagen: dinnerInfo(res.dinner) };
    },
  },
  {
    name: "skjul_avtale",
    description:
      "Skjuler en avtale i appen når den er avlyst (f.eks. «D&D er avlyst»). Selve kalenderen endres ikke. Bruk nøyaktig dato og tittel fra hent_kalender. " +
      "Returnerer middagen den dagen hvis avtalen var på kvelden: middagen kan ha vært planlagt enkel fordi noen var borte, så spør om den skal endres.",
    inputSchema: {
      type: "object",
      properties: { dato: { type: "string", description: "ÅÅÅÅ-MM-DD" }, tittel: { type: "string" } },
      required: ["dato", "tittel"],
    },
    run: async (ctx, args) => {
      const day = date(args.dato, "dato");
      const title = str(args.tittel);
      if (!title) throw new ToolError("Oppgi tittelen på avtalen.");
      const res = await hideEvent(ctx, await context(ctx), day, title);
      if (!res) throw new ToolError(`Fant ikke «${title}» ${weekday(day)} ${day} i kalenderen.`);
      await log(ctx, "hid_event", "calendar_event", null, { date: day, title: res.title });
      return { skjult: `${res.title} ${weekday(day)}`, middag_den_dagen: dinnerInfo(res.dinner) };
    },
  },
];
