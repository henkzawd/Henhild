import "server-only";
import { addDays, mondayOf, todayInOslo } from "@/lib/dates";
import { formatQuantity } from "@/lib/recipes/servings";
import { itemKey, mergeItems, parseQuickInput, type QuickItem } from "@/lib/shopping/parse-input";
import { mainListId, syncMenuToList } from "@/lib/shopping/server";
import { loadRegularItems } from "@/lib/shopping/running-low-server";
import { normalizeName } from "@/lib/shopping/running-low";
import { completeTask, TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";
import { describeRecurrence, osloParts, type Recurrence } from "@/lib/tasks/recurrence";
import { describeDue, osloDate } from "@/lib/tasks/group";
import { sendPush } from "@/lib/push/server";
import { householdEvents } from "@/lib/calendar/server";
import { isBilling, monthlyAmount, SUBSCRIPTION_COLUMNS, syncRenewalTask, upcomingCharge, type Billing, type Subscription } from "@/lib/subscriptions";
import { pickByName } from "./pick";
import { DATE, int, log, parseWhen, str, ToolError, type McpContext, type Tool } from "./common";
import { CHANGE_TOOLS } from "./change-tools";
import { INGREDIENT_COLUMNS, RECIPE_COLUMNS, recipeOut, type IngredientRow, type RecipeRow } from "./recipe-edit";
import { recipeDetail, RECIPE_TOOLS } from "./recipe-tools";
import { ORDER_TOOLS } from "./order-tools";
import { after } from "next/server";
import { EXTRA_USES, itemsForSimple, type ExtraUse } from "@/lib/menu/leftovers";
import { planningFacts } from "@/lib/menu/planning";
import { MEALS } from "@/lib/recipes/meals";
import { MENU_RULES } from "@/lib/menu/guide";
import { menuCosts } from "@/lib/menu/server";
import { estimatePrices } from "@/lib/ai/groceries";
import { foodSettings } from "@/lib/shopping/prices-server";
import { orderEstimate } from "@/lib/shopping/order";

export { parseWhen, ToolError };
export type { McpContext };

type Json = Record<string, unknown>;

async function members(ctx: McpContext) {
  const { data } = await ctx.admin
    .from("profiles")
    .select("id, display_name")
    .eq("household_id", ctx.householdId)
    .order("created_at");
  return (data ?? []) as { id: string; display_name: string }[];
}

async function findList(ctx: McpContext, name: string | null) {
  if (!name) {
    const id = await mainListId(ctx.admin, ctx.householdId);
    if (!id) throw new ToolError("Fant ingen handleliste.");
    return id;
  }
  const { data } = await ctx.admin
    .from("shopping_lists")
    .select("id, name")
    .eq("household_id", ctx.householdId)
    .eq("archived", false)
    .ilike("name", name);
  if (!data?.length) throw new ToolError(`Fant ingen liste som heter «${name}».`);
  return data[0].id as string;
}

/** Prices for a new proposal are looked up after the answer is sent, so they are ready when the family opens it. */
function priceInBackground(ctx: McpContext, planId: string) {
  try {
    after(async () => {
      const { unpriced } = await menuCosts(ctx.admin, ctx.householdId, planId);
      await estimatePrices(ctx.admin, ctx, unpriced);
    });
  } catch {
    // Not in a request (tests): the app asks when the menu is opened instead.
  }
}

const didYouMean = (other: object) => {
  const like = "like" in other ? (other.like as string[]) : [];
  return like.length ? ` Mente du ${like.map((l) => `«${l}»`).join(", ")}?` : "";
};

const RECURRENCES: Recurrence[] = ["none", "daily", "weekly", "monthly", "yearly", "after_done"];

export const TOOLS: Tool[] = [
  {
    name: "hent_handleliste",
    description:
      "Henter det som står igjen på familiens handleliste, sortert etter avdeling i butikken. Varer merket «kan droppes» er valgfrie (ofte ting vi har fra før). " +
      "Varer med «kjopes_hos» kjøper familien i en egen butikk (f.eks. brød på bakeriet): de skal ikke bestilles på Oda. " +
      "«snart_tomt» er ting de pleier å kjøpe jevnlig og som trolig snart går tomt, men som ikke står på listen.",
    inputSchema: {
      type: "object",
      properties: { liste: { type: "string", description: "Navn på listen. Utelat for hovedlisten." } },
    },
    run: async (ctx, args) => {
      const listId = await findList(ctx, str(args.liste));
      const [{ data: items }, { data: cats }, { data: lists }, regular, estimate, food] = await Promise.all([
        ctx.admin
          .from("shopping_items")
          .select("name, quantity, unit, category, optional, alternatives, note")
          .eq("list_id", listId)
          .eq("checked", false),
        ctx.admin.from("categories").select("slug, name, store_order").order("store_order"),
        ctx.admin.from("shopping_lists").select("name").eq("household_id", ctx.householdId).eq("archived", false),
        loadRegularItems(ctx.admin, ctx.householdId, todayInOslo()).catch(() => []),
        orderEstimate(ctx).catch(() => null),
        foodSettings(ctx.admin, ctx.householdId).catch(() => null),
      ]);
      const elsewhere = new Map(regular.filter((r) => r.buyWhere === "butikk").map((r) => [r.key, r.store ?? "egen butikk"]));
      const order = new Map((cats ?? []).map((c) => [c.slug, c]));
      const sorted = (items ?? []).sort(
        (a, b) => (order.get(a.category)?.store_order ?? 999) - (order.get(b.category)?.store_order ?? 999),
      );
      return {
        alle_lister: (lists ?? []).map((l) => l.name),
        varer: sorted.map((i) => ({
          navn: i.name,
          mengde: i.quantity !== null ? formatQuantity(Number(i.quantity), i.unit) : null,
          avdeling: order.get(i.category)?.name ?? "Annet",
          kan_droppes: i.optional,
          alternativer: i.alternatives,
          notat: i.note,
          kjopes_hos: elsewhere.get(normalizeName(i.name)) ?? null,
        })),
        snart_tomt: regular
          .filter((r) => r.due)
          .slice(0, 8)
          .map((r) => ({
            navn: r.name,
            kjopes_hos: r.buyWhere === "butikk" ? (r.store ?? "egen butikk") : null,
            pleier_kjopes_hver_dag: r.intervalDays,
            dager_siden_sist: r.daysSince,
          })),
        // A goal to steer by, never a limit.
        ...(str(args.liste) || !estimate || !food ? {} : { ca_sum_kr: estimate.total, varer_uten_pris: estimate.missing, veiledende_ukesmaal_kr: food.weekGoal }),
        kosthold: food?.diet ?? null,
      };
    },
  },
  {
    name: "legg_til_varer",
    description:
      "Legger varer på handlelisten. Hver vare kan ha mengde først, f.eks. «2 l melk», «500 g kjøttdeig», «bananer». Varer som allerede står på listen slås sammen.",
    inputSchema: {
      type: "object",
      properties: {
        varer: { type: "array", items: { type: "string" }, description: "Én vare per element." },
        liste: { type: "string", description: "Navn på listen. Utelat for hovedlisten." },
      },
      required: ["varer"],
    },
    run: async (ctx, args) => {
      const raw = Array.isArray(args.varer) ? args.varer.filter((v): v is string => typeof v === "string") : [];
      if (!raw.length) throw new ToolError("Ingen varer oppgitt.");
      const listId = await findList(ctx, str(args.liste));
      const { data: existing, error: readError } = await ctx.admin
        .from("shopping_items")
        .select("id, name, unit, quantity")
        .eq("list_id", listId)
        .eq("checked", false);
      if (readError) throw new ToolError("Fikk ikke lest handlelisten. Prøv igjen.");
      // The same thing twice in one message is one line, so nothing is added up from an old amount.
      const wanted = mergeItems(raw.flatMap((r) => parseQuickInput(r)));
      if (!wanted.length) throw new ToolError("Ingen varer oppgitt.");
      const same = (item: QuickItem) => (existing ?? []).find((e) => itemKey(e.name, e.unit) === itemKey(item.name, item.unit));
      const fresh = wanted.filter((w) => !same(w));
      const saved = await Promise.all([
        fresh.length
          ? ctx.admin
              .from("shopping_items")
              .insert(
                fresh.map((item) => ({
                  household_id: ctx.householdId,
                  list_id: listId,
                  name: item.name,
                  quantity: item.quantity,
                  unit: item.unit,
                  category: item.category,
                  source: "claude",
                  created_by: ctx.userId,
                })),
              )
              .then(({ error }) => ({ names: fresh.map((f) => f.name), error }))
          : { names: [] as string[], error: null },
        ...wanted
          .filter((w) => same(w))
          .map((item) => {
            const line = same(item)!;
            const quantity = line.quantity !== null && item.quantity !== null ? Number(line.quantity) + item.quantity : (item.quantity ?? line.quantity);
            return ctx.admin
              .from("shopping_items")
              .update({ quantity, optional: false })
              .eq("id", line.id)
              .then(({ error }) => ({ names: [item.name], error }));
          }),
      ]);
      const added = saved.filter((x) => !x.error).flatMap((x) => x.names);
      const failed = saved.filter((x) => x.error).flatMap((x) => x.names);
      if (failed.length) console.error("Could not add items", saved.find((x) => x.error)?.error?.message);
      if (!added.length) throw new ToolError("Kunne ikke legge til varene. Prøv igjen.");
      await log(ctx, "added_items", "shopping_list", listId, { items: added });
      return { lagt_til: added, ...(failed.length ? { ikke_lagret: failed } : {}) };
    },
  },
  {
    name: "huk_av_vare",
    description: "Huker av en vare på handlelisten (markerer den som kjøpt).",
    inputSchema: {
      type: "object",
      properties: { navn: { type: "string" }, liste: { type: "string" } },
      required: ["navn"],
    },
    run: async (ctx, args) => {
      const name = str(args.navn);
      if (!name) throw new ToolError("Mangler navn på varen.");
      const listId = await findList(ctx, str(args.liste));
      const { data } = await ctx.admin
        .from("shopping_items")
        .select("id, name")
        .eq("list_id", listId)
        .eq("checked", false);
      const { match, ...other } = pickByName(data ?? [], (d) => d.name as string, name);
      if (!match) throw new ToolError(`Fant ikke «${name}» på listen, så ingenting er huket av.${didYouMean(other)}`);
      const { error } = await ctx.admin.from("shopping_items").update({ checked: true, checked_by: ctx.userId }).eq("id", match.id);
      if (error) throw new ToolError(`Kunne ikke huke av «${match.name}». Prøv igjen.`);
      await log(ctx, "checked_item", "shopping_item", match.id, { name: match.name });
      return { huket_av: match.name };
    },
  },
  {
    name: "hent_oppgaver",
    description: "Henter åpne oppgaver i husstanden med forfallstid, hvem som har ansvaret og hvor ofte de gjentas. Private oppgaver tas ikke med.",
    inputSchema: { type: "object", properties: {} },
    run: async (ctx) => {
      const [{ data }, people] = await Promise.all([
        ctx.admin
          .from("tasks")
          .select(TASK_COLUMNS)
          .eq("household_id", ctx.householdId)
          .is("completed_at", null)
          .or(`is_private.eq.false,created_by.eq.${ctx.userId}`)
          .order("due_at", { nullsFirst: false }),
        members(ctx),
      ]);
      const today = todayInOslo();
      const name = (id: string | null) => people.find((p) => p.id === id)?.display_name ?? null;
      return ((data ?? []) as TaskRow[]).map((t) => {
        const due = t.snoozed_until ?? t.due_at;
        return {
          id: t.id,
          tittel: t.title,
          forfaller: due ? describeDue(due, today) : null,
          forfaller_dato: due ? osloDate(due) : null,
          forfalt: due ? osloDate(due) < today : false,
          gjentas: describeRecurrence(t.recurrence, t.recurrence_interval),
          ansvarlig: t.rotate ? `${name(t.assignee_id)} (bytter på)` : (name(t.assignee_id) ?? "Begge"),
          notat: t.notes,
        };
      });
    },
  },
  {
    name: "opprett_oppgave",
    description:
      "Lager en oppgave, eventuelt gjentakende og med påminnelse på telefonen. Gjentakelse: none, daily, weekly, monthly, yearly (fast rytme fra første dato) eller after_done (intervall = antall dager etter at den sist ble gjort).",
    inputSchema: {
      type: "object",
      properties: {
        tittel: { type: "string" },
        forfall: { type: "string", description: "Når den skal gjøres, «ÅÅÅÅ-MM-DD TT:MM» i norsk tid. Valgfritt for engangsoppgaver." },
        gjentakelse: { type: "string", enum: RECURRENCES },
        intervall: { type: "integer", minimum: 1, description: "Hver N-te dag/uke/måned/år, eller dager etter sist for after_done." },
        ansvarlig: { type: "string", description: "Fornavn på den som har ansvaret, «begge» eller «bytt på»." },
        paaminnelse: { type: "boolean", description: "Send push-varsel når den forfaller. Standard: ja hvis forfall er satt." },
        notat: { type: "string" },
      },
      required: ["tittel"],
    },
    run: async (ctx, args) => {
      const title = str(args.tittel);
      if (!title) throw new ToolError("Oppgaven trenger en tittel.");
      const due = parseWhen(str(args.forfall));
      const recurrence = (RECURRENCES as string[]).includes(String(args.gjentakelse)) ? (args.gjentakelse as Recurrence) : "none";
      if (recurrence !== "none" && !due) throw new ToolError("Gjentakende oppgaver trenger en første dato (forfall).");
      const who = (str(args.ansvarlig) ?? "begge").toLowerCase();
      const people = await members(ctx);
      const person = people.find((p) => p.display_name.toLowerCase().startsWith(who));
      const rotate = who.startsWith("bytt");
      const { data, error } = await ctx.admin
        .from("tasks")
        .insert({
          household_id: ctx.householdId,
          title,
          notes: str(args.notat),
          due_at: due,
          recurrence,
          recurrence_interval: Math.max(1, int(args.intervall) ?? 1),
          assignee_id: rotate ? ctx.userId : (person?.id ?? null),
          rotate,
          remind: typeof args.paaminnelse === "boolean" ? args.paaminnelse : !!due,
          source: "claude",
          created_by: ctx.userId,
        })
        .select("id")
        .single();
      if (error || !data) throw new ToolError("Kunne ikke lagre oppgaven.");
      await log(ctx, "created_task", "task", data.id, { title });
      return { opprettet: title, id: data.id };
    },
  },
  {
    name: "fullfor_oppgave",
    description: "Markerer en oppgave som gjort. Gjentakende oppgaver flyttes til neste gang.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, tittel: { type: "string", description: "Brukes hvis id ikke er kjent." } },
    },
    run: async (ctx, args) => {
      const id = str(args.id);
      const title = str(args.tittel);
      if (!id && !title) throw new ToolError("Oppgi id eller tittel.");
      const query = ctx.admin.from("tasks").select(TASK_COLUMNS).eq("household_id", ctx.householdId).is("completed_at", null);
      const { data } = await (id ? query.eq("id", id) : query);
      const mine = ((data ?? []) as TaskRow[]).filter((t) => !t.is_private || t.created_by === ctx.userId);
      const { match: task, ...other } = id ? { match: mine[0] ?? null } : pickByName(mine, (t) => t.title, title!);
      if (!task) throw new ToolError(`Fant ikke oppgaven, så ingenting er fullført.${didYouMean(other)}`);
      const res = await completeTask(ctx.admin, task, ctx.userId);
      if (res === "failed") throw new ToolError(`Kunne ikke fullføre «${task.title}». Prøv igjen.`);
      await log(ctx, "completed_task", "task", task.id, { title: task.title });
      return { gjort: task.title };
    },
  },
  {
    name: "hent_oppskrifter",
    description:
      "Henter familiens oppskrifter med tid (total og aktiv), vanskelighetsgrad, om de er favoritt, karakter (1–5), hvor ofte og når de sist ble laget, om de er prioritert neste uke, " +
      "porsjoner (voksne + barn), kilde og ingredienser med mengde og enhet. Bruk dette når du lager ukesmeny: velg retter som deler ingredienser, og varier. " +
      "Med id får du hele oppskriften, også fremgangsmåten og siste endringsnotat. Hent alltid med id før du bruker endre_oppskrift.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Hent én oppskrift med alt, også fremgangsmåten." },
        sok: { type: "string", description: "Del av navnet eller en merkelapp, f.eks. «fisk»." },
        maks_aktiv_tid: { type: "integer", description: "Bare retter med høyst så mange minutter aktiv tid." },
        bare_enkle: { type: "boolean" },
        gruppe: { type: "string", enum: MEALS, description: "Bare oppskrifter i denne gruppen, f.eks. middag når du lager ukesmeny. frokost gjelder også lunsj." },
      },
    },
    run: async (ctx, args) => {
      const id = str(args.id);
      if (id) {
        const recipe = await recipeDetail(ctx, id);
        if (!recipe) throw new ToolError("Fant ikke oppskriften. Bruk id fra hent_oppskrifter uten id.");
        return recipe;
      }
      const [{ data: recipes }, { data: stats }, { data: ings }] = await Promise.all([
        ctx.admin.from("recipes").select(RECIPE_COLUMNS).eq("household_id", ctx.householdId).eq("archived", false).order("title"),
        ctx.admin.from("recipe_stats").select("*").eq("household_id", ctx.householdId),
        // Only for the recipes listed, so dishes changed for one evening don't push others past the row limit.
        ctx.admin.from("recipe_ingredients").select(`${INGREDIENT_COLUMNS}, recipe:recipes!inner(archived)`).eq("household_id", ctx.householdId).eq("recipe.archived", false).order("position"),
      ]);
      const search = str(args.sok)?.toLowerCase();
      const maxActive = int(args.maks_aktiv_tid);
      const byRecipe = new Map<string, IngredientRow[]>();
      for (const i of (ings ?? []) as (IngredientRow & { recipe_id: string })[]) {
        byRecipe.set(i.recipe_id, [...(byRecipe.get(i.recipe_id) ?? []), i]);
      }
      return ((recipes ?? []) as RecipeRow[])
        .filter((r) => !search || r.title.toLowerCase().includes(search) || (r.tags as string[]).some((t) => t.includes(search)))
        .filter((r) => maxActive === null || (r.active_minutes ?? r.total_minutes ?? 999) <= maxActive)
        .filter((r) => !args.bare_enkle || r.difficulty === "enkel")
        .filter((r) => !str(args.gruppe) || (r.meals ?? ["middag"]).includes(str(args.gruppe)!))
        .map((r) => recipeOut(r, byRecipe.get(r.id) ?? [], (stats ?? []).find((x) => x.recipe_id === r.id), false));
    },
  },
  {
    name: "hent_ukesmeny",
    description: "Henter ukesmenyen for en uke (mandag–søndag) med status: draft (forslag), approved (godkjent) eller shopped (bestilt). " +
      "«planlegging» har reglene familien vil at menyen skal følge, og kosthold, ukesmål, merking av uka (besøk) og hva som ligger i fryseren. Les den før du lager en meny.",
    inputSchema: {
      type: "object",
      properties: { uke_start: { type: "string", description: "Mandag i uka, ÅÅÅÅ-MM-DD. Utelat for neste uke." } },
    },
    run: async (ctx, args) => {
      const start = str(args.uke_start) ?? addDays(mondayOf(todayInOslo()), 7);
      if (!DATE.test(start)) throw new ToolError("uke_start må være ÅÅÅÅ-MM-DD.");
      const { data } = await ctx.admin
        .from("meal_plans")
        .select("id, week_start, status, source, notes, entries:meal_plan_entries(date, title, note, adults, children, extra_portions, extra_use, items, recipe:recipes(id, title), tilbehor:meal_plan_sides(recipe:recipes(id, title)))")
        .eq("household_id", ctx.householdId)
        .eq("week_start", mondayOf(start))
        .maybeSingle();
      const planning = { regler: MENU_RULES, ...(await planningFacts(ctx.admin, ctx.householdId, mondayOf(start))) };
      // A draft everything has been taken out of is the same as no menu.
      if (!data || (data.status === "draft" && !(data.entries as unknown[] | null)?.length)) {
        return { uke_start: mondayOf(start), melding: "Ingen meny for denne uka ennå.", planlegging: planning };
      }
      return { ...data, planlegging: planning };
    },
  },
  {
    name: "lagre_ukesmeny_forslag",
    description:
      "Lagrer et forslag til ukesmeny som familien kan godkjenne eller endre i appen, og sender et varsel til begge. Hver dag har enten oppskrift_id (fra hent_oppskrifter) eller en fritekst-tittel (f.eks. «Fiskepinner og råkost» eller «Rester»). Bruk voksne/barn for dager der bare én forelder er hjemme, eller når det kommer gjester. Følg reglene i «planlegging» fra hent_ukesmeny. Kan ikke overskrive en meny som allerede er godkjent.",
    inputSchema: {
      type: "object",
      properties: {
        uke_start: { type: "string", description: "Mandag i uka, ÅÅÅÅ-MM-DD." },
        dager: {
          type: "array",
          items: {
            type: "object",
            properties: {
              dato: { type: "string" },
              oppskrift_id: { type: "string" },
              tittel: { type: "string" },
              notat: { type: "string", description: "F.eks. «Henrik på julebord: enkel middag for én voksen + barn». Bare om denne dagen, aldri påminnelser til en annen dag: appen minner selv om det som må gjøres kvelden før." },
              voksne: { type: "integer", minimum: 0 },
              barn: { type: "integer", minimum: 0 },
              ekstra_porsjoner: { type: "number", minimum: 0, description: "Når retten lages i stor porsjon: voksenporsjoner utover kveldens middag (2,5 = én familiemiddag til). Handlelisten økes." },
              resten_til: { type: "string", enum: EXTRA_USES, description: "Hva resten blir til." },
              rester_fra: { type: "string", description: "ÅÅÅÅ-MM-DD: denne dagen spiser rester av middagen fra den datoen. Ingen oppskrift eller tittel trengs." },
              varer: { type: "array", items: { type: "string" }, description: "For middager uten oppskrift: det som må kjøpes, mengde først, f.eks. «1 pk fiskegrateng»." },
            },
            required: ["dato"],
          },
        },
        notat: { type: "string", description: "Kort begrunnelse for menyen som vises i appen." },
      },
      required: ["uke_start", "dager"],
    },
    run: async (ctx, args) => {
      const start = str(args.uke_start);
      if (!start || !DATE.test(start)) throw new ToolError("uke_start må være ÅÅÅÅ-MM-DD.");
      const week = mondayOf(start);
      const days = Array.isArray(args.dager) ? (args.dager as Json[]) : [];
      if (!days.length) throw new ToolError("Ingen dager i forslaget.");

      const { data: existing } = await ctx.admin
        .from("meal_plans")
        .select("id, status")
        .eq("household_id", ctx.householdId)
        .eq("week_start", week)
        .maybeSingle();
      if (existing && existing.status !== "draft") {
        throw new ToolError("Menyen for denne uka er allerede godkjent. Be familien endre den i appen.");
      }
      const { data: plan, error } = await ctx.admin
        .from("meal_plans")
        .upsert(
          { household_id: ctx.householdId, week_start: week, status: "draft", source: "claude", notes: str(args.notat), created_by: ctx.userId },
          { onConflict: "household_id,week_start" },
        )
        .select("id")
        .single();
      if (error || !plan) throw new ToolError("Kunne ikke lagre menyen.");

      const { data: recipes } = await ctx.admin.from("recipes").select("id, title").eq("household_id", ctx.householdId);
      const known = new Set((recipes ?? []).map((r) => r.id));
      const titles = new Map((recipes ?? []).map((r) => [r.id as string, r.title as string]));
      const usable = (id: string | null) => (id && known.has(id) ? id : null);
      const inWeek = (d: string | null): d is string => !!d && DATE.test(d) && d >= week && d <= addDays(week, 6);
      const dishOn = new Map(days.map((d) => [str(d.dato), usable(str(d.oppskrift_id)) ? titles.get(str(d.oppskrift_id)!)! : str(d.tittel)]));
      const batches = new Set<string>();
      const rows = days
        .map((d) => {
          const date = str(d.dato);
          const recipeId = usable(str(d.oppskrift_id));
          const from = str(d.rester_fra);
          // Leftovers of a dinner earlier the same week.
          const source = !recipeId && inWeek(from) && date && from < date && dishOn.get(from) ? from : null;
          const title = source ? `Rester: ${dishOn.get(source)}` : str(d.tittel);
          if (!inWeek(date) || (!recipeId && !title)) return null;
          if (source) batches.add(source);
          const extra = source || typeof d.ekstra_porsjoner !== "number" || !(d.ekstra_porsjoner > 0) ? 0 : Math.min(20, Math.round(d.ekstra_porsjoner * 2) / 2);
          const lines = Array.isArray(d.varer) ? d.varer.filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => v.trim().slice(0, 80)).slice(0, 12) : [];
          return {
            source,
            row: {
              date,
              recipe_id: recipeId,
              title: recipeId ? null : title,
              note: str(d.notat),
              adults: int(d.voksne) ?? 2,
              children: int(d.barn) ?? 1,
              extra_portions: extra,
              extra_use: extra ? (((EXTRA_USES as string[]).includes(String(d.resten_til)) ? d.resten_til : "middag") as ExtraUse) : null,
              items: recipeId || source ? [] : lines.length ? lines : itemsForSimple(title ?? ""),
            },
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);
      if (!rows.length) throw new ToolError("Ingen gyldige dager. Sjekk datoer og oppskrift-id-er.");
      for (const { row } of rows) {
        // Someone eats leftovers of it, so there has to be enough: at least one more family dinner.
        if (batches.has(row.date)) Object.assign(row, { extra_portions: row.extra_portions || 2.5, extra_use: "middag" });
      }

      // The old days are replaced in one step: either the whole proposal is saved, or nothing has changed.
      const { error: saveError } = await ctx.admin.rpc("replace_menu_days", {
        p_plan_id: plan.id,
        p_days: rows.map((r) => ({ ...r.row, leftover_from: r.source })),
      });
      if (saveError) {
        console.error("Could not save the menu", saveError.message);
        throw new ToolError("Kunne ikke lagre menyen. Den gamle er ikke endret. Prøv igjen.");
      }
      await log(ctx, "proposed_menu", "meal_plan", plan.id, { days: rows.length });
      priceInBackground(ctx, plan.id as string);

      const people = await members(ctx);
      await sendPush(
        ctx.admin,
        people.map((p) => p.id),
        { title: "Ukesmenyen er klar", body: "Se over og godkjenn, så er handlelisten klar til Oda.", url: "/mat", tag: `menu-${week}` },
      );
      return { lagret: rows.length, uke_start: week, status: "draft" };
    },
  },
  {
    name: "godkjenn_ukesmeny",
    description: "Godkjenner ukesmenyen og lager handlelisten fra den. Bruk bare når familien har sagt at menyen er godkjent.",
    inputSchema: {
      type: "object",
      properties: { uke_start: { type: "string", description: "Mandag i uka, ÅÅÅÅ-MM-DD." } },
      required: ["uke_start"],
    },
    run: async (ctx, args) => {
      const start = str(args.uke_start);
      if (!start || !DATE.test(start)) throw new ToolError("uke_start må være ÅÅÅÅ-MM-DD.");
      const { data: plan } = await ctx.admin
        .from("meal_plans")
        .select("id, status")
        .eq("household_id", ctx.householdId)
        .eq("week_start", mondayOf(start))
        .maybeSingle();
      if (!plan) throw new ToolError("Fant ingen meny for den uka.");
      if (plan.status === "shopped") throw new ToolError("Denne uka er alt bestilt.");
      await ctx.admin.from("meal_plans").update({ status: "approved" }).eq("id", plan.id);
      const res = await syncMenuToList(ctx.admin, plan.id, "claude", ctx.householdId, { addFixed: plan.status === "draft" });
      await log(ctx, "approved_menu", "meal_plan", plan.id);
      if ("error" in res) throw new ToolError(res.error);
      return { godkjent: true, varer_lagt_til: res.added, av_dem_faste_varer: res.fixed };
    },
  },
  {
    name: "hent_dagens_brief",
    description: "Kort oversikt over dagen: middag fra ukesmenyen, oppgaver som forfaller i dag eller er forfalt, og hvor mye som står på handlelisten.",
    inputSchema: { type: "object", properties: {} },
    run: async (ctx) => {
      const today = todayInOslo();
      const tasks = (await TOOLS.find((t) => t.name === "hent_oppgaver")!.run(ctx, {})) as { forfaller_dato: string | null; forfalt: boolean }[];
      const { data: dinner } = await ctx.admin
        .from("meal_plan_entries")
        .select("title, note, recipe:recipes(title, total_minutes, active_minutes), tilbehor:meal_plan_sides(recipe:recipes(title))")
        .eq("household_id", ctx.householdId)
        .eq("date", today)
        .maybeSingle();
      const listId = await mainListId(ctx.admin, ctx.householdId);
      const { count } = await ctx.admin
        .from("shopping_items")
        .select("id", { count: "exact", head: true })
        .eq("list_id", listId ?? "")
        .eq("checked", false)
        .eq("optional", false);
      const now = osloParts(new Date());
      return {
        dato: today,
        klokka: `${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}`,
        middag: dinner ?? null,
        oppgaver_i_dag: tasks.filter((t) => t.forfaller_dato === today),
        forfalte_oppgaver: tasks.filter((t) => t.forfalt),
        varer_paa_handlelisten: count ?? 0,
      };
    },
  },
  {
    name: "hent_kalender",
    description:
      "Avtaler i familiens kalendere for en periode. «kalender» er kalenderens navn (f.eks. en felleskalender eller en persons egen), eller personen for planer lagt inn i appen. Bruk dette før ukesmenyen lages, for å se kvelder der en voksen er borte.",
    inputSchema: {
      type: "object",
      properties: {
        fra: { type: "string", description: "ÅÅÅÅ-MM-DD, standard i dag" },
        dager: { type: "integer", description: "Antall dager, standard 7, maks 31" },
      },
    },
    run: async (ctx, args) => {
      const from = str(args.fra) && DATE.test(str(args.fra)!) ? str(args.fra)! : todayInOslo();
      const days = Math.min(31, Math.max(1, int(args.dager) ?? 7));
      const events = await householdEvents(ctx.admin, ctx.householdId, from, addDays(from, days - 1));
      return events.map((e) => ({
        tittel: e.title,
        fra_dato: e.startDate,
        til_dato: e.endDate,
        klokka: e.time,
        slutt: e.endTime,
        sted: e.location,
        kalender: e.owner,
      }));
    },
  },
  {
    name: "hent_onskeliste",
    description: "Ønskelisten: ting familien vurderer å kjøpe, med siste pris, laveste pris, målpris og eventuell dato de trengs innen (needed_by).",
    inputSchema: { type: "object", properties: {} },
    run: async (ctx) => {
      const { data } = await ctx.admin
        .from("wishes")
        .select("id, title, url, notes, priority, needed_by, target_price, last_price, last_store, lowest_price, usual_price, lowest_90d, deal_note, check_frequency, last_checked_at, status")
        .eq("household_id", ctx.householdId)
        .neq("status", "archived")
        .order("created_at", { ascending: false });
      return data ?? [];
    },
  },
  {
    name: "legg_til_onske",
    description: "Legger noe på ønskelisten, med valgfri produktlenke og målpris. Appen sjekker prisen jevnlig og varsler ved prisfall.",
    inputSchema: {
      type: "object",
      properties: {
        tittel: { type: "string" },
        lenke: { type: "string", description: "https-lenke til produktsiden" },
        detaljer: { type: "string" },
        maalpris: { type: "number", description: "Varsle når prisen er på eller under dette (kr)" },
        sjekk: { type: "string", enum: ["daily", "weekly", "never"], description: "Hvor ofte prisen sjekkes, standard weekly" },
        prioritet: { type: "integer", enum: [1, 2, 3], description: "1 = høy, 2 = middels (standard), 3 = lav" },
        trengs_innen: { type: "string", description: "ÅÅÅÅ-MM-DD hvis det må kjøpes innen en dato, f.eks. vinterdress før vinteren" },
      },
      required: ["tittel"],
    },
    run: async (ctx, args) => {
      const title = str(args.tittel);
      if (!title) throw new ToolError("Mangler tittel.");
      const url = str(args.lenke);
      if (url && !/^https?:\/\//.test(url)) throw new ToolError("Lenken må starte med https://");
      const freq = ["daily", "weekly", "never"].includes(String(args.sjekk)) ? String(args.sjekk) : "weekly";
      const { data, error } = await ctx.admin
        .from("wishes")
        .insert({
          household_id: ctx.householdId,
          created_by: ctx.userId,
          title,
          url,
          notes: str(args.detaljer),
          target_price: typeof args.maalpris === "number" ? Math.round(args.maalpris) : null,
          check_frequency: freq,
          priority: [1, 2, 3].includes(Number(args.prioritet)) ? Number(args.prioritet) : 2,
          needed_by: /^\d{4}-\d{2}-\d{2}$/.test(String(args.trengs_innen ?? "")) ? String(args.trengs_innen) : null,
          source: "claude",
        })
        .select("id, title")
        .single();
      if (error || !data) throw new ToolError("Kunne ikke lagre ønsket.");
      await log(ctx, "added_wish", "wish", data.id, { title });
      return { lagt_til: data };
    },
  },
  {
    name: "registrer_pris",
    description: "Lagrer en pris du har funnet for et ønske (f.eks. etter et nettsøk), så den kommer med i prishistorikken.",
    inputSchema: {
      type: "object",
      properties: {
        onske_id: { type: "string" },
        pris: { type: "number" },
        butikk: { type: "string" },
        lenke: { type: "string" },
      },
      required: ["onske_id", "pris"],
    },
    run: async (ctx, args) => {
      const id = str(args.onske_id);
      const price = typeof args.pris === "number" && args.pris > 0 ? args.pris : null;
      if (!id || !price) throw new ToolError("Mangler ønske eller pris.");
      const { data: wish } = await ctx.admin
        .from("wishes")
        .select("id, lowest_price")
        .eq("id", id)
        .eq("household_id", ctx.householdId)
        .maybeSingle();
      if (!wish) throw new ToolError("Fant ikke ønsket.");
      const store = str(args.butikk);
      const url = str(args.lenke);
      await ctx.admin.from("price_observations").insert({ household_id: ctx.householdId, wish_id: id, price, store, url, source: "claude" });
      const lowest = wish.lowest_price === null ? price : Math.min(Number(wish.lowest_price), price);
      await ctx.admin
        .from("wishes")
        .update({ last_price: price, last_store: store, last_price_url: url, lowest_price: lowest, last_checked_at: new Date().toISOString() })
        .eq("id", id);
      await log(ctx, "price", "wish", id, { price, store });
      return { lagret: true, laveste_pris: lowest };
    },
  },
  {
    name: "hent_abonnementer",
    description: "Familiens abonnementer og faste kostnader, med beløp, hvor ofte og neste trekk, pluss sum per måned.",
    inputSchema: { type: "object", properties: {} },
    run: async (ctx) => {
      const { data } = await ctx.admin
        .from("subscriptions")
        .select("id, name, amount_nok, billing, next_charge, category, active")
        .eq("household_id", ctx.householdId)
        .order("name");
      const rows = (data ?? []).map((r) => ({
        ...r,
        amount_nok: Number(r.amount_nok),
        next_charge: upcomingCharge(r.next_charge as string | null, r.billing as Billing, todayInOslo()),
      }));
      const perMonth = rows.filter((r) => r.active).reduce((sum, r) => sum + monthlyAmount(r.amount_nok, r.billing as Billing), 0);
      return { abonnementer: rows, sum_per_maned: Math.round(perMonth), sum_per_aar: Math.round(perMonth * 12) };
    },
  },
  {
    name: "legg_til_abonnement",
    description: "Registrerer et abonnement eller en fast kostnad. Årlige og halvårlige får automatisk en påminnelse en uke før fornyelse.",
    inputSchema: {
      type: "object",
      properties: {
        navn: { type: "string" },
        belop: { type: "number", description: "Kroner per trekk" },
        hyppighet: { type: "string", enum: ["week", "month", "quarter", "halfyear", "year"] },
        neste_trekk: { type: "string", description: "ÅÅÅÅ-MM-DD (valgfritt)" },
        kategori: { type: "string" },
      },
      required: ["navn", "belop", "hyppighet"],
    },
    run: async (ctx, args) => {
      const name = str(args.navn);
      const amount = typeof args.belop === "number" && args.belop >= 0 ? args.belop : null;
      if (!name || amount === null || !isBilling(args.hyppighet)) throw new ToolError("Mangler navn, beløp eller hyppighet.");
      const next = str(args.neste_trekk);
      const { data, error } = await ctx.admin
        .from("subscriptions")
        .insert({
          household_id: ctx.householdId,
          created_by: ctx.userId,
          name,
          amount_nok: amount,
          billing: args.hyppighet,
          next_charge: next && DATE.test(next) ? next : null,
          category: str(args.kategori),
          source: "claude",
        })
        .select(SUBSCRIPTION_COLUMNS)
        .single();
      if (error || !data) throw new ToolError("Kunne ikke lagre abonnementet.");
      await syncRenewalTask(ctx.admin, data as Subscription);
      await log(ctx, "added_subscription", "subscription", (data as Subscription).id, { name });
      return { lagt_til: { id: (data as Subscription).id, navn: name } };
    },
  },
  ...CHANGE_TOOLS,
  ...ORDER_TOOLS,
  ...RECIPE_TOOLS,
];

export async function callTool(ctx: McpContext, name: string, args: Json) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { content: [{ type: "text", text: `Ukjent verktøy: ${name}` }], isError: true };
  try {
    const result = await tool.run(ctx, args ?? {});
    return { content: [{ type: "text", text: JSON.stringify(result, null, 1) }] };
  } catch (err) {
    const message = err instanceof ToolError ? err.message : "Noe gikk galt i 3. skift. Prøv igjen.";
    if (!(err instanceof ToolError)) console.error("MCP tool failed", name, err);
    return { content: [{ type: "text", text: message }], isError: true };
  }
}
