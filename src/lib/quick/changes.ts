import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatDay, mondayOf } from "@/lib/dates";
import { followMenu, removeEntry, replaceEntry, settleLeftovers } from "@/lib/menu/server";
import { itemsForSimple } from "@/lib/menu/leftovers";
import { householdEvents, type HouseholdEvent } from "@/lib/calendar/server";
import { parseWhen } from "@/lib/mcp/common";
import { describeDue } from "@/lib/tasks/group";
import { allRows } from "@/lib/supabase/all-rows";
import { monthReports } from "@/lib/budget/categories";

/**
 * What the quick-add box can change or remove, and the facts Claude needs to point at the right thing
 * (ids for list items and tasks, dates for dinners and calendar events).
 */
export type Ctx = { admin: SupabaseClient; householdId: string; userId: string };

export type Dinner = { id: string; plan_id: string; date: string; title: string; recipe_id: string | null; status: string; adults: number; children: number; note: string | null };

export async function changeContext(ctx: Ctx, today: string, { quickly = false } = {}) {
  const { admin, householdId, userId } = ctx;
  const [items, tasks, entries, recipes, events] = await Promise.all([
    admin.from("shopping_items").select("id, name, quantity, unit").eq("household_id", householdId).eq("checked", false).limit(200),
    admin
      .from("tasks")
      .select("id, title, due_at, snoozed_until, is_private, created_by")
      .eq("household_id", householdId)
      .is("completed_at", null)
      .limit(200),
    admin
      .from("meal_plan_entries")
      .select("id, plan_id, date, title, recipe_id, adults, children, note, recipe:recipes(title), plan:meal_plans(status)")
      .eq("household_id", householdId)
      // From the start of this week (or yesterday, on a Monday), so past days can be cleared too.
      .gte("date", [mondayOf(today), addDays(today, -1)].sort()[0])
      .lte("date", addDays(today, 20))
      .order("date"),
    admin.from("recipes").select("id, title, tags, total_minutes").eq("household_id", householdId).eq("archived", false).limit(300),
    householdEvents(admin, householdId, today, addDays(today, 20), { quickly }).catch(() => [] as HouseholdEvent[]),
  ]);
  type EntryRow = {
    id: string;
    plan_id: string;
    date: string;
    title: string | null;
    recipe_id: string | null;
    adults: number;
    children: number;
    note: string | null;
    recipe: { title: string } | null;
    plan: { status: string } | null;
  };
  const dinners: Dinner[] = ((entries.data ?? []) as unknown as EntryRow[]).map((e) => ({
    id: e.id,
    plan_id: e.plan_id,
    date: e.date,
    title: e.recipe?.title ?? e.title ?? "Middag",
    recipe_id: e.recipe_id,
    status: e.plan?.status ?? "draft",
    adults: e.adults,
    children: e.children,
    note: e.note,
  }));
  return {
    items: (items.data ?? []) as { id: string; name: string; quantity: number | null; unit: string | null }[],
    tasks: ((tasks.data ?? []) as { id: string; title: string; due_at: string | null; snoozed_until: string | null; is_private: boolean; created_by: string }[]).filter(
      (t) => !t.is_private || t.created_by === userId,
    ),
    dinners,
    recipes: (recipes.data ?? []) as { id: string; title: string; tags: string[]; total_minutes: number | null }[],
    events,
  };
}
export type ChangeContext = Awaited<ReturnType<typeof changeContext>>;

/** Compact lines for Claude's prompt. */
export function describeContext(c: ChangeContext, today: string) {
  const day = (d: string) => `${formatDay(d, { weekday: "long" })} ${d}`;
  return [
    `Handlelisten (id: vare): ${c.items.map((i) => `${i.id}: ${i.quantity ? `${Number(i.quantity)} ${i.unit ?? ""} `.replace(/\s+/g, " ") : ""}${i.name}`).join("; ") || "tom"}`,
    `Åpne oppgaver (id: tittel, når): ${c.tasks.map((t) => `${t.id}: ${t.title}${t.due_at ? `, ${describeDue(t.snoozed_until ?? t.due_at, today)}` : ""}`).join("; ") || "ingen"}`,
    `Middager i planen: ${c.dinners.map((d) => `${day(d.date)}: ${d.title}${d.adults !== 2 || d.children !== 1 ? ` (${d.adults} voksne, ${d.children} barn)` : ""}`).join("; ") || "ingen"}`,
    `Kalenderen: ${c.events.map((e) => `${day(e.startDate)}${e.time ? ` ${e.time}` : " hele dagen"}: «${e.title}»${e.owner ? ` (${e.owner})` : ""}`).join("; ") || "ingenting"}`,
    `Oppskrifter (id: tittel): ${c.recipes.map((r) => `${r.id}: ${r.title}${r.total_minutes ? ` (${r.total_minutes} min)` : ""}`).join("; ") || "ingen"}`,
  ].join("\n");
}

/** Removes shopping items by id. Returns their names. */
export async function removeItems(ctx: Ctx, c: ChangeContext, ids: string[]) {
  const items = c.items.filter((i) => ids.includes(i.id));
  if (!items.length) return [];
  await ctx.admin.from("shopping_items").delete().eq("household_id", ctx.householdId).in("id", items.map((i) => i.id));
  return items.map((i) => i.name);
}

/** Deletes open tasks by id. Returns their titles. */
export async function removeTasks(ctx: Ctx, c: ChangeContext, ids: string[]) {
  const tasks = c.tasks.filter((t) => ids.includes(t.id));
  if (!tasks.length) return [];
  const { error } = await ctx.admin.from("tasks").delete().eq("household_id", ctx.householdId).in("id", tasks.map((t) => t.id));
  if (error) return [];
  return tasks.map((t) => t.title);
}

/** Moves a task to a new time ("ÅÅÅÅ-MM-DD TT:MM"). */
export async function moveTask(ctx: Ctx, c: ChangeContext, id: string, when: string) {
  const task = c.tasks.find((t) => t.id === id);
  if (!task) return null;
  const due = parseWhen(when);
  const { error } = await ctx.admin.from("tasks").update({ due_at: due, month_day: null, notified_at: null, snoozed_until: null }).eq("id", id).eq("household_id", ctx.householdId);
  return error ? null : task.title;
}

const resync = async (ctx: Ctx, planIds: string[]) => (await followMenu(ctx, planIds)).changed;

async function planFor(ctx: Ctx, date: string): Promise<string | null> {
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

/** Removes the dinner on a day, and its ingredients from the shopping list if the menu was approved. */
export async function removeDinner(ctx: Ctx, c: ChangeContext, date: string) {
  const dinner = c.dinners.find((d) => d.date === date);
  if (!dinner) return null;
  const removed = await removeEntry(ctx, dinner.id);
  const listChanged = await resync(ctx, [dinner.plan_id]);
  return { title: dinner.title, listChanged, notes: removed?.notes ?? [] };
}

export type DinnerSwap = {
  dato: string;
  oppskrift_id: string | null;
  tittel: string | null;
  bytt_med_dato: string | null;
  voksne: number | null;
  barn: number | null;
};

/** Swaps two days, or puts a new dinner (recipe or free text) on a day. */
export async function swapDinner(ctx: Ctx, c: ChangeContext, s: DinnerSwap) {
  const a = c.dinners.find((d) => d.date === s.dato);
  if (s.bytt_med_dato) {
    const b = c.dinners.find((d) => d.date === s.bytt_med_dato);
    if (!a && !b) return null;
    const touched: string[] = [];
    for (const [entry, to] of [
      [a, s.bytt_med_dato],
      [b, s.dato],
    ] as const) {
      if (!entry) continue;
      const plan = await planFor(ctx, to);
      if (!plan) continue;
      await ctx.admin.from("meal_plan_entries").update({ date: to, plan_id: plan }).eq("id", entry.id);
      touched.push(entry.plan_id, plan);
    }
    await settleLeftovers(ctx, touched);
    const listChanged = await resync(ctx, touched);
    return { notes: [] as string[], text: `byttet middagene ${formatDay(s.dato, { weekday: "long" })} og ${formatDay(s.bytt_med_dato, { weekday: "long" })}`, listChanged };
  }

  const recipe = s.oppskrift_id ? c.recipes.find((r) => r.id === s.oppskrift_id) : null;
  const title = recipe ? null : s.tittel?.trim().slice(0, 120) || null;
  if (!recipe && !title) return null;
  const plan = await planFor(ctx, s.dato);
  if (!plan) return null;
  let notes: string[] = [];
  if (a) {
    const res = await replaceEntry(ctx, a.id, { recipe, title, adults: s.voksne, children: s.barn });
    if (!res) return null;
    notes = res.notes;
  } else {
    const { error } = await ctx.admin.from("meal_plan_entries").insert({
      plan_id: plan,
      household_id: ctx.householdId,
      date: s.dato,
      recipe_id: recipe?.id ?? null,
      title,
      adults: s.voksne ?? 2,
      children: s.barn ?? 1,
      items: title ? itemsForSimple(title) : [],
    });
    if (error) return null;
  }
  const listChanged = await resync(ctx, [plan, ...(a ? [a.plan_id] : [])]);
  const name = recipe?.title ?? title!;
  return {
    notes,
    text: a
      ? `byttet middag ${formatDay(s.dato, { weekday: "long" })} fra ${a.title} til ${name}`
      : `la ${name} inn som middag ${formatDay(s.dato, { weekday: "long" })}`,
    listChanged,
  };
}

/** Same dinner, for a different number of people (e.g. one adult away). */
export async function resizeDinner(ctx: Ctx, c: ChangeContext, date: string, adults: number | null, children: number | null) {
  const dinner = c.dinners.find((d) => d.date === date);
  if (!dinner || (adults === null && children === null)) return null;
  const next = { adults: Math.max(0, adults ?? dinner.adults), children: Math.max(0, children ?? dinner.children) };
  await ctx.admin.from("meal_plan_entries").update(next).eq("id", dinner.id).eq("household_id", ctx.householdId);
  const listChanged = await resync(ctx, [dinner.plan_id]);
  return { title: dinner.title, ...next, listChanged };
}

/**
 * Hides a calendar event in the app (the family's own calendar is never changed). If it was an evening
 * event and there is a dinner that day, the dinner may have been planned around it.
 */
export async function hideEvent(ctx: Ctx, c: ChangeContext, date: string, title: string) {
  const event = c.events.find((e) => e.title.toLowerCase() === title.toLowerCase() && e.startDate <= date && date <= e.endDate);
  if (!event) return null;
  if (event.localId) {
    // Told to the app earlier: just remove it.
    await ctx.admin.from("calendar_local_events").delete().eq("id", event.localId).eq("household_id", ctx.householdId);
  } else {
    // Already hidden is fine (unique per day and title).
    await ctx.admin.from("calendar_hidden_events").insert({ household_id: ctx.householdId, date, title: event.title, created_by: ctx.userId });
  }
  const evening = event.time === null || event.time >= "15:00" || event.endDate > event.startDate;
  const dinner = evening ? c.dinners.find((d) => d.date === date) : undefined;
  return { title: event.title, owner: event.owner, dinner: dinner ?? null, evening };
}

export type NewEvent = { dato: string; til_dato: string | null; tid: string | null; tittel: string; hvem: string | null };

/** A plan told to the app ("jeg er på julebord fredag"). Returns the dinner that day if it is an evening plan. */
export async function addLocalEvent(ctx: Ctx, c: ChangeContext, e: NewEvent, people: { id: string; first: string }[], writerFirst: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.dato) || !e.tittel.trim()) return null;
  const who = (e.hvem ?? writerFirst).toLowerCase();
  const person = people.find((p) => p.first.toLowerCase() === who) ?? null;
  const time = e.tid && /^\d{2}:\d{2}$/.test(e.tid) ? e.tid : null;
  const end = e.til_dato && /^\d{4}-\d{2}-\d{2}$/.test(e.til_dato) && e.til_dato > e.dato ? e.til_dato : null;
  const { error } = await ctx.admin.from("calendar_local_events").insert({
    household_id: ctx.householdId,
    date: e.dato,
    end_date: end,
    time,
    title: e.tittel.trim().slice(0, 120),
    person_id: person?.id ?? null,
    created_by: ctx.userId,
  });
  if (error) return null;
  const evening = time === null || time >= "15:00" || !!end;
  return { title: e.tittel.trim(), person: person?.first ?? null, evening, dinner: evening ? (c.dinners.find((d) => d.date === e.dato) ?? null) : null };
}

/** Whether the text may ask about something, so the facts for answers are worth fetching. Rather once too often. */
export function mayAsk(text: string) {
  return /\?|(^|[^\p{L}])(hva|hvor|hvem|hvilke[nt]?|hvordan|når|kan|har vi|er det|mangler|trenger|ingrediens\p{L}*|budsjett\p{L}*|brukt|bruker|penger|kroner|kr|råd|spar\p{L}*|pris\p{L}*|kost\p{L}*|ønske\p{L}*)([^\p{L}]|$)/iu.test(text);
}

/** Extra facts so the box can answer questions ("hva mangler til tacoen?", "hvor mye har vi brukt på mat?"). */
export async function questionFacts(ctx: Ctx, c: ChangeContext, today: string) {
  const recipeIds = [...new Set(c.dinners.map((d) => d.recipe_id).filter((x): x is string => !!x))];
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthStart = `${addDays(monthStart, -1).slice(0, 7)}-01`;
  const [ingredients, wishes, tx, overrides, settings] = await Promise.all([
    recipeIds.length
      ? ctx.admin.from("recipe_ingredients").select("recipe_id, name, quantity, unit, optional").in("recipe_id", recipeIds).eq("household_id", ctx.householdId)
      : Promise.resolve({ data: [] as { recipe_id: string; name: string; quantity: number | null; unit: string | null; optional: boolean }[] }),
    ctx.admin.from("wishes").select("title, last_price, last_store, target_price").eq("household_id", ctx.householdId).eq("status", "active").limit(50),
    allRows<{ date: string; text: string; amount: number }>((from, to) =>
      ctx.admin
        .from("bank_transactions")
        .select("date, text, amount")
        .eq("household_id", ctx.householdId)
        .gte("date", lastMonthStart)
        .order("date")
        .order("id")
        .range(from, to),
    ),
    ctx.admin.from("bank_merchant_categories").select("merchant_key, category").eq("household_id", ctx.householdId),
    ctx.admin.from("budget_settings").select("income_nok, savings_goal_nok, limits").eq("household_id", ctx.householdId).maybeSingle(),
  ]);
  const byRecipe = new Map<string, string[]>();
  for (const i of (ingredients.data ?? []) as { recipe_id: string; name: string; quantity: number | null; unit: string | null; optional: boolean }[]) {
    const line = `${i.quantity ? `${Number(i.quantity)} ${i.unit ?? ""} `.replace(/\s+/g, " ") : ""}${i.name}${i.optional ? " (valgfri)" : ""}`;
    byRecipe.set(i.recipe_id, [...(byRecipe.get(i.recipe_id) ?? []), line]);
  }
  const months = monthReports(
    tx.map((t) => ({ ...t, amount: Number(t.amount) })),
    new Map((overrides.data ?? []).map((o) => [o.merchant_key as string, o.category as string])),
  );
  const money = months
    .map((m) => `${m.month}: brukt ${Math.round(m.spent)} kr (${Object.entries(m.byCategory).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ")})`)
    .join("; ");
  return [
    `Ingredienser i planlagte middager: ${c.dinners.filter((d) => d.recipe_id && byRecipe.has(d.recipe_id)).map((d) => `${d.date} ${d.title}: ${byRecipe.get(d.recipe_id!)!.join(", ")}`).join(" | ") || "ingen"}`,
    `Ønskeliste: ${(wishes.data ?? []).map((w) => `${w.title}${w.last_price ? ` (${Number(w.last_price)} kr hos ${w.last_store ?? "?"})` : ""}`).join("; ") || "tom"}`,
    `Budsjett: ${money || "ingen kontoutskrifter lastet opp"}${settings.data ? `. Grenser per måned: ${JSON.stringify(settings.data.limits)}, inntekt ${settings.data.income_nok ?? "?"}, sparemål ${settings.data.savings_goal_nok ?? "?"}` : ""}`,
  ].join("\n");
}
