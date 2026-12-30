import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "@/lib/supabase/all-rows";
import { addDays, formatDay, mondayOf, todayInOslo } from "@/lib/dates";
import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import { portions } from "@/lib/recipes/servings";
import { buildShoppingFromMenu, type MenuIngredient } from "@/lib/shopping/from-menu";
import { withFixed } from "@/lib/shopping/fixed";
import { listCost, priceBook, unpriced, usedCost, type ItemPrice, type PriceLine } from "@/lib/shopping/prices";
import { loadPrices } from "@/lib/shopping/prices-server";
import { dueFixedStaples, planForShopping, sideInputs, syncMenuToList, type PlannedSide } from "@/lib/shopping/server";
import { isBatchFriendly, itemsForSimple, mealsFrom, type ExtraUse } from "./leftovers";
import { tidyNote, tradeDays } from "./day-before";
import { sidesFollow } from "./sides";
import { kindOf, rankDishes, type RankedDish } from "./rank";

type Ctx = { admin: SupabaseClient; householdId: string };

export type Entry = {
  id: string;
  plan_id: string;
  date: string;
  title: string | null;
  note: string | null;
  recipe_id: string | null;
  adults: number;
  children: number;
  extra_portions: number;
  extra_use: ExtraUse | null;
  leftover_of: string | null;
  items: string[];
  recipe: { title: string; tags: string[]; priority: string } | null;
};
const ENTRY_COLUMNS =
  "id, plan_id, date, title, note, recipe_id, adults, children, extra_portions, extra_use, leftover_of, items, recipe:recipes(title, tags, priority)";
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

/** The dinners on these days have changed, so what the notes on the days around them say about them is out of date. */
async function tidyNotes(ctx: Ctx, changed: string[]) {
  const days = [...changed].sort();
  const { data } = await ctx.admin
    .from("meal_plan_entries")
    .select("id, date, note")
    .eq("household_id", ctx.householdId)
    .gte("date", addDays(days[0], -3))
    .lte("date", addDays(days[days.length - 1], 3))
    .not("note", "is", null);
  for (const e of (data ?? []) as { id: string; date: string; note: string }[]) {
    const note = tidyNote(e.note, e.date, changed);
    if (note !== e.note.trim()) await ctx.admin.from("meal_plan_entries").update({ note }).eq("id", e.id);
  }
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
  await tidyNotes(ctx, rest.map((r) => r.date));
  return `${formatDay(rest[0].date, { weekday: "long" })} er ledig nå, for der sto restene.`;
}

/** Swapped out or removed: the family passed on it, so it stops being «prioritert neste uke» and won't just come back. */
async function dropPriority(ctx: Ctx, entry: Entry) {
  if (!entry.recipe_id || entry.recipe?.priority !== "next_week") return null;
  const { data: elsewhere } = await ctx.admin
    .from("meal_plan_entries")
    .select("id")
    .eq("household_id", ctx.householdId)
    .eq("recipe_id", entry.recipe_id)
    .neq("id", entry.id)
    .gte("date", todayInOslo());
  if (elsewhere?.length) return null;
  await ctx.admin.from("recipes").update({ priority: "none" }).eq("id", entry.recipe_id).eq("household_id", ctx.householdId);
  return `${entry.recipe.title} er ikke lenger prioritert for neste uke.`;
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
  if (next.recipe?.id !== before.recipe_id) notes.push(await dropPriority(ctx, before), await sidesFollow(ctx, before.id, next.recipe?.id ?? null));
  await tidyNotes(ctx, [before.date]);
  if (keepsBatch) {
    const rest = await restOf(ctx, before.id);
    if (rest.length) {
      await ctx.admin.from("meal_plan_entries").update({ title: `Rester: ${next.recipe!.title}`, note: null }).in("id", rest.map((r) => r.id));
      notes.push(`Lages i stor porsjon, så ${weekday(rest[0].date)} blir rester av den.`);
    }
  }
  return { notes: notes.filter((n): n is string => !!n) };
}

/** The same dinner in another version (see saveDishChange): people, big batch and leftovers stay as they are. */
export async function switchVersion(ctx: Ctx, entryId: string, recipe: { id: string; title: string }): Promise<{ planId: string; notes: string[] } | null> {
  const before = await entryById(ctx, entryId);
  if (!before) return null;
  if (before.recipe_id !== recipe.id) {
    const { error } = await ctx.admin.from("meal_plan_entries").update({ recipe_id: recipe.id, title: null, note: null, chosen_alternatives: {} }).eq("id", entryId);
    if (error) return null;
  }
  const rest = await restOf(ctx, entryId);
  if (rest.length) await ctx.admin.from("meal_plan_entries").update({ title: `Rester: ${recipe.title}` }).in("id", rest.map((r) => r.id));
  const note = before.recipe_id !== recipe.id ? await dropPriority(ctx, before) : null;
  return { planId: before.plan_id, notes: note ? [note] : [] };
}

/** Takes a dinner off the week. */
export async function removeEntry(ctx: Ctx, entryId: string): Promise<{ planId: string; notes: string[] } | null> {
  const entry = await entryById(ctx, entryId);
  if (!entry) return null;
  const notes = [await dropRest(ctx, entry.id), await freezeRest(ctx, entry), await dropPriority(ctx, entry)].filter((n): n is string => !!n);
  await ctx.admin.from("meal_plan_entries").delete().eq("id", entry.id);
  await tidyNotes(ctx, [entry.date]);
  return { planId: entry.plan_id, notes };
}

/** The id of the week's menu, made when it isn't there yet. */
export async function planFor(ctx: Ctx & { userId: string }, date: string): Promise<string | null> {
  const week = mondayOf(date);
  const { data } = await ctx.admin.from("meal_plans").select("id").eq("household_id", ctx.householdId).eq("week_start", week).maybeSingle();
  if (data) return data.id as string;
  const { data: created } = await ctx.admin
    .from("meal_plans")
    .insert({ household_id: ctx.householdId, week_start: week, created_by: ctx.userId })
    .select("id")
    .single();
  return (created?.id as string) ?? null;
}

/** Puts entries on new days. If one can't be saved, those before it are put back, so no dinner is lost or doubled. */
async function place(ctx: Ctx, moves: { entry: Entry; to: { date: string; adults: number; children: number; note: string | null }; planId: string }[]) {
  const done: Entry[] = [];
  for (const { entry, to, planId } of moves) {
    const { error } = await ctx.admin
      .from("meal_plan_entries")
      .update({ plan_id: planId, date: to.date, adults: to.adults, children: to.children, note: to.note })
      .eq("id", entry.id)
      .eq("household_id", ctx.householdId);
    if (error) {
      for (const { id, plan_id, date, adults, children, note } of done) await ctx.admin.from("meal_plan_entries").update({ plan_id, date, adults, children, note }).eq("id", id);
      return false;
    }
    done.push(entry);
  }
  return true;
}

const trade = (ctx: Ctx, a: Entry, b: Entry) => {
  const to = tradeDays(a, b);
  return place(ctx, [
    { entry: a, to: to.a, planId: b.plan_id },
    { entry: b, to: to.b, planId: a.plan_id },
  ]);
};

const titleOf = (e: Entry) => e.recipe?.title ?? e.title ?? "Middagen";

/** Moves a dinner to another day. If there is one there already, the two trade places. */
export async function moveDinner(ctx: Ctx & { userId: string }, from: string, to: string): Promise<{ planIds: string[]; titles: string[]; notes: string[] } | null> {
  if (from === to) return null;
  const { data } = await ctx.admin.from("meal_plan_entries").select(ENTRY_COLUMNS).eq("household_id", ctx.householdId).in("date", [from, to]);
  const rows = (data ?? []) as unknown as Entry[];
  const a = rows.find((e) => e.date === from);
  const b = rows.find((e) => e.date === to);
  if (!a && !b) return null;
  if (a && b) {
    if (!(await trade(ctx, a, b))) return null;
  } else {
    const entry = (a ?? b)!;
    const day = a ? to : from;
    const planId = await planFor(ctx, day);
    if (!planId) return null;
    const { adults, children } = entry;
    if (!(await place(ctx, [{ entry, planId, to: { date: day, adults, children, note: tidyNote(entry.note, entry.date, [from, to], true) } }]))) return null;
  }
  const { data: plans } = await ctx.admin.from("meal_plan_entries").select("plan_id").eq("household_id", ctx.householdId).in("date", [from, to]);
  const planIds = [...new Set([...rows.map((e) => e.plan_id), ...(plans ?? []).map((p) => p.plan_id as string)])];
  const settled = await settleLeftovers(ctx, planIds);
  await tidyNotes(ctx, [...new Set([from, to, ...settled])]);
  return {
    planIds,
    titles: [a, b].filter((e): e is Entry => !!e).map(titleOf),
    notes: settled.length ? ["Rester kan ikke spises før retten er laget, så de to byttet plass."] : [],
  };
}

/** After dinners moved: leftovers can't come before the dish they are from, so those two trade days. Returns those days. */
async function settleLeftovers(ctx: Ctx, planIds: string[]): Promise<string[]> {
  const { data } = await ctx.admin.from("meal_plan_entries").select(ENTRY_COLUMNS).in("plan_id", planIds).eq("household_id", ctx.householdId);
  const rows = (data ?? []) as unknown as Entry[];
  const days: string[] = [];
  for (const r of rows) {
    const source = rows.find((x) => x.id === r.leftover_of);
    if (!source || source.date <= r.date || !(await trade(ctx, source, r))) continue;
    days.push(r.date, source.date);
    [source.date, r.date] = [r.date, source.date];
    [source.plan_id, r.plan_id] = [r.plan_id, source.plan_id];
  }
  return days;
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
  sides?: PlannedSide[];
};

/** The lines a dinner uses with its side dishes, for just that dinner. */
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
    ...sideInputs(e),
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
      .select("id, adults, children, extra_portions, items, recipe:recipes(title, base_servings, ingredients:recipe_ingredients(id, name, quantity, unit, category, optional, note, alternatives)), sides:meal_plan_sides(recipe:recipes(title, base_servings, ingredients:recipe_ingredients(id, name, quantity, unit, category, optional, note, alternatives)))")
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

export type Suggestion = RankedDish & {
  /** Another dinner this week with the same kind of food, e.g. chicken on Thursday. */
  sameKind: { kind: string; date: string } | null;
};

/** The family's own recipes for one day, best first (see rankDishes). Not what was eaten lately or is planned already. */
export async function dinnerSuggestions(supabase: SupabaseClient, householdId: string, date: string): Promise<{ suggestions: Suggestion[]; bigBatch: boolean }> {
  const [{ data: recipes }, { data: stats }, { data: recent }, ings] = await Promise.all([
    supabase.from("recipes").select("id, title, tags, total_minutes, active_minutes, priority, favorite").eq("household_id", householdId).eq("archived", false).contains("meals", ["middag"]),
    supabase.from("recipe_stats").select("recipe_id, avg_rating").eq("household_id", householdId),
    supabase
      .from("meal_plan_entries")
      .select("date, recipe_id, items, extra_portions, recipe:recipes(tags, based_on), sides:meal_plan_sides(recipe_id)")
      .eq("household_id", householdId)
      .gte("date", addDays(date, -14))
      .lte("date", addDays(date, 7)),
    allRows<{ recipe_id: string; name: string }>((from, to) =>
      supabase.from("recipe_ingredients").select("recipe_id, name").eq("household_id", householdId).eq("optional", false).order("id").range(from, to),
    ),
  ]);
  type Planned = { date: string; recipe_id: string | null; items: string[] | null; extra_portions: number; recipe: { tags: string[]; based_on: string | null } | null; sides: { recipe_id: string }[] };
  const planned = (recent ?? []) as unknown as Planned[];
  const others = planned.filter((e) => e.date !== date);
  const own = planned.find((e) => e.date === date);
  // A version of a dish counts as the dish, but the original may replace its own version.
  const taken = new Set([own?.recipe_id, ...others.flatMap((e) => [e.recipe_id, e.recipe?.based_on])]);

  const names = new Map<string, string[]>();
  for (const i of ings) names.set(i.recipe_id, [...(names.get(i.recipe_id) ?? []), i.name]);
  const week = others.filter((e) => mondayOf(e.date) === mondayOf(date));
  const bought = week.flatMap((e) => [
    ...(e.recipe_id ? (names.get(e.recipe_id) ?? []) : (e.items ?? []).map((line) => parseIngredientLine(line).name)),
    ...e.sides.flatMap((s) => names.get(s.recipe_id) ?? []),
  ]);

  type R = { id: string; title: string; tags: string[]; total_minutes: number | null; active_minutes: number | null; priority: string; favorite: boolean };
  const dishes = ((recipes ?? []) as R[])
    .filter((r) => !taken.has(r.id))
    .map((r) => {
      const rating = (stats ?? []).find((s) => s.recipe_id === r.id)?.avg_rating;
      return {
        id: r.id,
        title: r.title,
        tags: r.tags,
        minutes: r.total_minutes,
        activeMinutes: r.active_minutes,
        favorite: r.favorite,
        rating: rating == null ? null : Number(rating),
        prioritized: r.priority === "next_week",
        ingredients: names.get(r.id) ?? [],
      };
    });
  const suggestions = rankDishes(dishes, bought, date).map((d) => {
    const kind = kindOf(d.tags);
    const same = kind && week.find((e) => e.recipe && kindOf(e.recipe.tags) === kind);
    return { ...d, sameKind: same ? { kind: kind!, date: same.date } : null };
  });
  return { suggestions, bigBatch: Number(own?.extra_portions ?? 0) > 0 };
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
