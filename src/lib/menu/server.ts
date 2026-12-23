import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "@/lib/supabase/all-rows";
import { addDays, formatDay, mondayOf } from "@/lib/dates";
import { portions } from "@/lib/recipes/servings";
import { buildShoppingFromMenu, type MenuIngredient } from "@/lib/shopping/from-menu";
import { withFixed } from "@/lib/shopping/fixed";
import { listCost, priceBook, unpriced, usedCost, type ItemPrice, type PriceLine } from "@/lib/shopping/prices";
import { loadPrices } from "@/lib/shopping/prices-server";
import { dueFixedStaples, planForShopping, syncMenuToList } from "@/lib/shopping/server";
import { isBatchFriendly, itemsForSimple, mealsFrom, type ExtraUse } from "./leftovers";

type Ctx = { admin: SupabaseClient; householdId: string };

export type Entry = {
  id: string;
  plan_id: string;
  date: string;
  title: string | null;
  recipe_id: string | null;
  adults: number;
  children: number;
  extra_portions: number;
  extra_use: ExtraUse | null;
  leftover_of: string | null;
  items: string[];
  recipe: { title: string; tags: string[] } | null;
};
const ENTRY_COLUMNS =
  "id, plan_id, date, title, recipe_id, adults, children, extra_portions, extra_use, leftover_of, items, recipe:recipes(title, tags)";
const weekday = (d: string) => formatDay(d, { weekday: "long" }).toLowerCase();

async function entryById(ctx: Ctx, id: string): Promise<Entry | null> {
  const { data } = await ctx.admin.from("meal_plan_entries").select(ENTRY_COLUMNS).eq("id", id).eq("household_id", ctx.householdId).maybeSingle();
  return (data as unknown as Entry | null) ?? null;
}

/** Days that were going to eat what is left of this dinner. */
async function restOf(ctx: Ctx, id: string): Promise<Entry[]> {
  const { data } = await ctx.admin.from("meal_plan_entries").select(ENTRY_COLUMNS).eq("leftover_of", id).eq("household_id", ctx.householdId);
  return (data ?? []) as unknown as Entry[];
}

/** The rest was meant for a day that got another dinner: it goes in the freezer instead. */
async function freezeRest(ctx: Ctx, leftover: Entry) {
  if (!leftover.leftover_of) return null;
  const source = await entryById(ctx, leftover.leftover_of);
  if (!source || !(Number(source.extra_portions) > 0)) return null;
  const others = (await restOf(ctx, source.id)).filter((e) => e.id !== leftover.id);
  if (others.length) return null;
  await ctx.admin.from("meal_plan_entries").update({ extra_use: "fryser" }).eq("id", source.id);
  return `Resten av ${(source.recipe?.title ?? source.title ?? "middagen").toLowerCase()} fra ${weekday(source.date)} går i fryseren.`;
}

/** Without the big batch there is nothing left to eat on the other days. */
async function dropRest(ctx: Ctx, sourceId: string) {
  const rest = await restOf(ctx, sourceId);
  if (!rest.length) return null;
  await ctx.admin.from("meal_plan_entries").delete().in("id", rest.map((r) => r.id));
  return `${formatDay(rest[0].date, { weekday: "long" })} er ledig nå, for der sto restene.`;
}

/**
 * Puts another dinner on a day without touching the rest of the week. A big batch stays a big batch when the new
 * dish suits it; otherwise the days that would have eaten the rest are freed. Returns anything worth telling.
 */
export async function replaceEntry(
  ctx: Ctx,
  entryId: string,
  next: { recipe?: { id: string; title: string; tags?: string[] } | null; title?: string | null; adults?: number | null; children?: number | null; items?: string[] },
): Promise<{ notes: string[] } | null> {
  const before = await entryById(ctx, entryId);
  if (!before) return null;
  const title = next.recipe ? null : next.title?.trim().slice(0, 120) || null;
  if (!next.recipe && !title) return null;
  const notes: (string | null)[] = [];
  const keepsBatch = Number(before.extra_portions) > 0 && !!next.recipe && isBatchFriendly(next.recipe.title, next.recipe.tags ?? []);
  if (Number(before.extra_portions) > 0 && !keepsBatch) notes.push(await dropRest(ctx, before.id));
  notes.push(await freezeRest(ctx, before));
  const { error } = await ctx.admin
    .from("meal_plan_entries")
    .update({
      recipe_id: next.recipe?.id ?? null,
      title,
      note: null,
      chosen_alternatives: {},
      include_optional: false,
      adults: next.adults ?? before.adults,
      children: next.children ?? before.children,
      items: next.recipe ? [] : (next.items ?? itemsForSimple(title!)),
      leftover_of: null,
      ...(keepsBatch ? {} : { extra_portions: 0, extra_use: null }),
    })
    .eq("id", before.id);
  if (error) return null;
  if (keepsBatch) {
    const rest = await restOf(ctx, before.id);
    if (rest.length) {
      await ctx.admin.from("meal_plan_entries").update({ title: `Rester: ${next.recipe!.title}`, note: null }).in("id", rest.map((r) => r.id));
      notes.push(`Lages i stor porsjon, så ${weekday(rest[0].date)} blir rester av den.`);
    }
  }
  return { notes: notes.filter((n): n is string => !!n) };
}

/** Takes a dinner off the week. */
export async function removeEntry(ctx: Ctx, entryId: string): Promise<{ planId: string; notes: string[] } | null> {
  const entry = await entryById(ctx, entryId);
  if (!entry) return null;
  const notes = [await dropRest(ctx, entry.id), await freezeRest(ctx, entry)].filter((n): n is string => !!n);
  await ctx.admin.from("meal_plan_entries").delete().eq("id", entry.id);
  return { planId: entry.plan_id, notes };
}

/** After dinners moved: leftovers can't come before the dish they are from, so those two trade days. */
export async function settleLeftovers(ctx: Ctx, planIds: string[]) {
  const { data } = await ctx.admin.from("meal_plan_entries").select("id, plan_id, date, leftover_of").in("plan_id", planIds).eq("household_id", ctx.householdId);
  const rows = (data ?? []) as { id: string; plan_id: string; date: string; leftover_of: string | null }[];
  for (const r of rows) {
    const source = rows.find((x) => x.id === r.leftover_of);
    if (!source || source.date <= r.date) continue;
    await ctx.admin.from("meal_plan_entries").update({ date: r.date, plan_id: r.plan_id }).eq("id", source.id);
    await ctx.admin.from("meal_plan_entries").update({ date: source.date, plan_id: source.plan_id }).eq("id", r.id);
    [source.date, r.date] = [r.date, source.date];
  }
}

/** An approved menu has put its ingredients on the list, so the list follows. An ordered one is left alone. */
export async function followMenu(ctx: Ctx, planIds: string[]) {
  const { data } = await ctx.admin.from("meal_plans").select("id, status").in("id", [...new Set(planIds)]).eq("household_id", ctx.householdId);
  let changed = false;
  for (const p of data ?? []) {
    if (p.status !== "approved") continue;
    await syncMenuToList(ctx.admin, p.id as string, "menu", ctx.householdId);
    changed = true;
  }
  return { changed, ordered: (data ?? []).some((p) => p.status === "shopped") };
}

type CostEntry = {
  id: string;
  adults: number;
  children: number;
  extra_portions: number;
  items: string[] | null;
  recipe: { title: string; base_servings: number; ingredients: MenuIngredient[] } | null;
};

/** The lines a dinner uses, for just that dinner. */
function dinnerLines(e: CostEntry) {
  return buildShoppingFromMenu([
    {
      recipeTitle: e.recipe?.title ?? "",
      baseServings: Number(e.recipe?.base_servings ?? 0),
      adults: e.adults,
      children: e.children,
      extraPortions: Number(e.extra_portions ?? 0),
      includeOptional: false,
      chosenAlternatives: {},
      ingredients: (e.recipe?.ingredients ?? []).map((i) => ({ ...i, quantity: i.quantity === null ? null : Number(i.quantity) })),
      items: e.recipe ? [] : (e.items ?? []),
    },
  ]).filter((l) => !l.optional);
}

export type DinnerCost = { total: number; perMeal: number; meals: number };

/** About what a dinner costs, from the amounts it uses. Null until most of it has a price. */
export function dinnerCost(e: CostEntry, prices: ItemPrice[]): DinnerCost | null {
  const book = priceBook(prices);
  const costs = dinnerLines(e).map((l) => usedCost(l, book));
  const known = costs.filter((c): c is number => c !== null);
  if (!known.length || known.length < costs.length * 0.7) return null;
  const total = known.reduce((s, c) => s + c, 0);
  const meals = mealsFrom(e.adults, e.children, Number(e.extra_portions ?? 0));
  return { total, meals, perMeal: total / meals };
}

/**
 * The whole week as it will be on the list (whole packs, with the fixed items that are due), and what still
 * lacks a price.
 */
export async function menuCosts(supabase: SupabaseClient, householdId: string, planId: string) {
  const [plan, prices, fixed, { data }] = await Promise.all([
    planForShopping(supabase, planId),
    loadPrices(supabase, householdId),
    dueFixedStaples(supabase, householdId),
    supabase
      .from("meal_plan_entries")
      .select("id, adults, children, extra_portions, items, recipe:recipes(title, base_servings, ingredients:recipe_ingredients(id, name, quantity, unit, category, optional, note, alternatives))")
      .eq("plan_id", planId),
  ]);
  const drafts = plan ? buildShoppingFromMenu(plan.entries) : [];
  const week = withFixed(drafts, fixed, (f) => ({ name: f.name, quantity: f.quantity, unit: f.unit, category: "annet", optional: false, alternatives: null, note: null })).filter((l) => !l.optional);
  const book = priceBook(prices);
  const entries = (data ?? []) as unknown as CostEntry[];
  const lines: PriceLine[] = [...week, ...entries.flatMap(dinnerLines)];
  return {
    week: listCost(week, book),
    hasFixed: fixed.length > 0,
    dinners: Object.fromEntries(entries.map((e) => [e.id, dinnerCost(e, prices)])) as Record<string, DinnerCost | null>,
    unpriced: unpriced(lines, book).map(({ name, quantity, unit }) => ({ name, quantity, unit })),
  };
}
export type MenuCosts = Awaited<ReturnType<typeof menuCosts>>;

/** Big batches put in the freezer the last two months that no dinner has used since. */
export async function inFreezer(supabase: SupabaseClient, householdId: string, before: string) {
  const { data } = await supabase
    .from("meal_plan_entries")
    .select("date, title, extra_portions, extra_use, recipe:recipes(title)")
    .eq("household_id", householdId)
    .gte("date", addDays(before, -60))
    .lt("date", addDays(before, 7))
    .order("date");
  const rows = (data ?? []) as unknown as { date: string; title: string | null; extra_portions: number; extra_use: string | null; recipe: { title: string } | null }[];
  return rows
    .filter((r) => r.extra_use === "fryser" && Number(r.extra_portions) > 0 && r.date < before)
    .map((r) => ({ rett: r.recipe?.title ?? r.title ?? "Middag", porsjoner: Number(r.extra_portions), frosset: r.date }))
    .filter((f) => !rows.some((r) => r.date > f.frosset && /fryser/i.test(r.title ?? "") && (r.title ?? "").toLowerCase().includes(f.rett.toLowerCase())));
}

export type Candidate = { id: string; title: string; minutes: number | null; rating: number | null; tags: string[]; ingredients: string[]; score: number };

/** The family's own recipes that suit a day best: liked, not eaten lately, using what is bought for the week anyway. */
export async function rankAlternatives(supabase: SupabaseClient, householdId: string, entry: Pick<Entry, "plan_id" | "date" | "recipe_id" | "extra_portions">): Promise<Candidate[]> {
  const [{ data: recipes }, { data: stats }, { data: recent }, ings] = await Promise.all([
    supabase.from("recipes").select("id, title, tags, total_minutes, active_minutes, priority").eq("household_id", householdId).eq("archived", false),
    supabase.from("recipe_stats").select("recipe_id, avg_rating, last_cooked_on").eq("household_id", householdId),
    supabase
      .from("meal_plan_entries")
      .select("date, recipe_id, plan_id")
      .eq("household_id", householdId)
      .gte("date", addDays(entry.date, -14))
      .lte("date", addDays(entry.date, 7)),
    allRows<{ recipe_id: string; name: string }>((from, to) =>
      supabase.from("recipe_ingredients").select("recipe_id, name").eq("household_id", householdId).eq("optional", false).order("id").range(from, to),
    ),
  ]);
  const planned = new Set((recent ?? []).map((r) => r.recipe_id as string));
  const names = new Map<string, Set<string>>();
  for (const i of ings) names.set(i.recipe_id, (names.get(i.recipe_id) ?? new Set()).add(i.name.toLowerCase()));
  const bought = new Set((recent ?? []).filter((r) => r.plan_id === entry.plan_id && r.recipe_id !== entry.recipe_id).flatMap((r) => [...(names.get(r.recipe_id as string) ?? [])]));
  const day = new Date(`${entry.date}T12:00:00Z`).getUTCDay();
  const weekend = day === 0 || day === 6;
  const batch = Number(entry.extra_portions) > 0;
  type R = { id: string; title: string; tags: string[]; total_minutes: number | null; active_minutes: number | null; priority: string };
  return ((recipes ?? []) as R[])
    .filter((r) => !planned.has(r.id) && (!batch || isBatchFriendly(r.title, r.tags)))
    .map((r) => {
      const s = (stats ?? []).find((x) => x.recipe_id === r.id);
      const rating = s?.avg_rating == null ? null : Number(s.avg_rating);
      const shared = [...(names.get(r.id) ?? [])].filter((n) => bought.has(n)).length;
      const slow = !weekend && (r.active_minutes ?? r.total_minutes ?? 30) > 35;
      const score =
        (rating ?? 3.4) * 2 + Math.min(shared, 4) * 0.7 + (r.priority === "next_week" ? 4 : 0) - (slow ? 3 : 0) - (rating !== null && rating < 3 ? 4 : 0) + (r.tags.includes("fredag") && day === 5 ? 1.5 : 0);
      return { id: r.id, title: r.title, minutes: r.total_minutes, rating, tags: r.tags, ingredients: [...(names.get(r.id) ?? [])], score };
    })
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "nb"));
}

const KIND = ["fisk", "skalldyr", "vegetar", "kylling", "kjøttdeig", "svin", "lam"];
const kindOf = (tags: string[]) => KIND.find((k) => tags.includes(k)) ?? "annet";

/** Best first, but with different kinds of food in each group of three. */
export function inVariedThrees(ranked: Candidate[], groups = 3): Candidate[] {
  const rest = [...ranked];
  const out: Candidate[] = [];
  while (out.length < groups * 3 && rest.length) {
    const three: Candidate[] = [];
    for (let i = 0; i < rest.length && three.length < 3; ) {
      if (three.some((p) => kindOf(p.tags) === kindOf(rest[i].tags))) i++;
      else three.push(...rest.splice(i, 1));
    }
    while (three.length < 3 && rest.length) three.push(rest.shift()!);
    out.push(...three);
  }
  return out;
}

/** «Stor porsjon»: one more family dinner of this, for another day, the lunch box or the freezer. Null = just tonight. */
export async function setBatch(ctx: Ctx, entryId: string, use: ExtraUse | null): Promise<{ planId: string; notes: string[] } | null> {
  const entry = await entryById(ctx, entryId);
  if (!entry?.recipe) return null;
  const notes: (string | null)[] = [];
  if (use !== "middag") notes.push(await dropRest(ctx, entry.id));
  if (use === "middag" && !(await restOf(ctx, entry.id)).length) {
    const { data } = await ctx.admin.from("meal_plan_entries").select("date").eq("plan_id", entry.plan_id);
    const taken = new Set((data ?? []).map((d) => d.date as string));
    const sunday = addDays(mondayOf(entry.date), 6);
    const free = [2, 1, 3].map((n) => addDays(entry.date, n)).find((d) => d <= sunday && !taken.has(d));
    if (!free) return { planId: entry.plan_id, notes: ["Ingen ledig dag de neste tre dagene. Fjern en middag først, eller velg fryser."] };
    await ctx.admin.from("meal_plan_entries").insert({
      plan_id: entry.plan_id,
      household_id: ctx.householdId,
      date: free,
      title: `Rester: ${entry.recipe.title}`,
      leftover_of: entry.id,
      adults: entry.adults,
      children: entry.children,
    });
  }
  await ctx.admin
    .from("meal_plan_entries")
    .update({ extra_portions: use ? Number(entry.extra_portions) || portions(entry.adults, entry.children) : 0, extra_use: use })
    .eq("id", entry.id);
  return { planId: entry.plan_id, notes: notes.filter((n): n is string => !!n) };
}

export { entryById };
