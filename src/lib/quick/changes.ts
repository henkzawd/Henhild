import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatDay, mondayOf } from "@/lib/dates";
import { syncMenuToList } from "@/lib/shopping/server";
import { householdEvents, type HouseholdEvent } from "@/lib/calendar/server";
import { parseWhen } from "@/lib/mcp/tools";
import { describeDue } from "@/lib/tasks/group";

/**
 * What the quick-add box can change or remove, and the facts Claude needs to point at the right thing
 * (ids for list items and tasks, dates for dinners and calendar events).
 */
export type Ctx = { admin: SupabaseClient; householdId: string; userId: string };

export type Dinner = { id: string; plan_id: string; date: string; title: string; status: string; adults: number; children: number; note: string | null };

export async function changeContext(ctx: Ctx, today: string) {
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
      .select("id, plan_id, date, title, adults, children, note, recipe:recipes(title), plan:meal_plans(status)")
      .eq("household_id", householdId)
      .gte("date", addDays(today, -1))
      .lte("date", addDays(today, 20))
      .order("date"),
    admin.from("recipes").select("id, title, tags, total_minutes").eq("household_id", householdId).eq("archived", false).limit(300),
    householdEvents(admin, householdId, today, addDays(today, 20)).catch(() => [] as HouseholdEvent[]),
  ]);
  type EntryRow = {
    id: string;
    plan_id: string;
    date: string;
    title: string | null;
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
  await ctx.admin.from("tasks").delete().eq("household_id", ctx.householdId).in("id", tasks.map((t) => t.id));
  return tasks.map((t) => t.title);
}

/** Moves a task to a new time ("ÅÅÅÅ-MM-DD TT:MM"). */
export async function moveTask(ctx: Ctx, c: ChangeContext, id: string, when: string) {
  const task = c.tasks.find((t) => t.id === id);
  if (!task) return null;
  const due = parseWhen(when);
  await ctx.admin.from("tasks").update({ due_at: due, snoozed_until: null }).eq("id", id).eq("household_id", ctx.householdId);
  return task.title;
}

async function resync(ctx: Ctx, planIds: string[]) {
  const unique = [...new Set(planIds)];
  const { data } = await ctx.admin.from("meal_plans").select("id, status").in("id", unique).eq("household_id", ctx.householdId);
  let synced = false;
  for (const p of data ?? []) {
    // Only an approved menu has put its ingredients on the shopping list.
    if (p.status !== "approved") continue;
    await syncMenuToList(ctx.admin, p.id as string, "menu", ctx.householdId);
    synced = true;
  }
  return synced;
}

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
  await ctx.admin.from("meal_plan_entries").delete().eq("id", dinner.id).eq("household_id", ctx.householdId);
  const listChanged = await resync(ctx, [dinner.plan_id]);
  return { title: dinner.title, listChanged };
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
    const listChanged = await resync(ctx, touched);
    return { text: `byttet middagene ${formatDay(s.dato, { weekday: "long" })} og ${formatDay(s.bytt_med_dato, { weekday: "long" })}`, listChanged };
  }

  const recipe = s.oppskrift_id ? c.recipes.find((r) => r.id === s.oppskrift_id) : null;
  const title = recipe ? null : s.tittel?.trim().slice(0, 120) || null;
  if (!recipe && !title) return null;
  const plan = await planFor(ctx, s.dato);
  if (!plan) return null;
  if (a) await ctx.admin.from("meal_plan_entries").delete().eq("id", a.id);
  const { error } = await ctx.admin.from("meal_plan_entries").insert({
    plan_id: plan,
    household_id: ctx.householdId,
    date: s.dato,
    recipe_id: recipe?.id ?? null,
    title,
    adults: s.voksne ?? a?.adults ?? 2,
    children: s.barn ?? a?.children ?? 1,
  });
  if (error) return null;
  const listChanged = await resync(ctx, [plan, ...(a ? [a.plan_id] : [])]);
  const name = recipe?.title ?? title!;
  return {
    text: a
      ? `byttet middag ${formatDay(s.dato, { weekday: "long" })} fra ${a.title} til ${name}`
      : `la ${name} inn som middag ${formatDay(s.dato, { weekday: "long" })}`,
    listChanged,
  };
}

/**
 * Hides a calendar event in the app (the family's own calendar is never changed). If it was an evening
 * event and there is a dinner that day, the dinner may have been planned around it.
 */
export async function hideEvent(ctx: Ctx, c: ChangeContext, date: string, title: string) {
  const event = c.events.find((e) => e.title.toLowerCase() === title.toLowerCase() && e.startDate <= date && date <= e.endDate);
  if (!event) return null;
  // Already hidden is fine (unique per day and title).
  await ctx.admin.from("calendar_hidden_events").insert({ household_id: ctx.householdId, date, title: event.title, created_by: ctx.userId });
  const evening = event.time === null || event.time >= "15:00" || event.endDate > event.startDate;
  const dinner = evening ? c.dinners.find((d) => d.date === date) : undefined;
  return { title: event.title, owner: event.owner, dinner: dinner ?? null, evening };
}
