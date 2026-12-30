import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, mondayOf } from "@/lib/dates";
import { needsDayBefore } from "@/lib/menu/day-before";
import { shopWeek } from "@/lib/shopping/prices-server";
import { TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";
import { bucketOf } from "@/lib/tasks/group";
import { householdEvents, type HouseholdEvent } from "@/lib/calendar/server";
import { isOnDay } from "@/lib/calendar/parse";
import { upcomingCharge, type Billing } from "@/lib/subscriptions";

export type Dinner = {
  title: string;
  note: string | null;
  recipe: { id: string; title: string; total_minutes: number | null; active_minutes: number | null; tags: string[]; steps: string[] } | null;
  sides: { recipe: { title: string } }[];
} | null;

/**
 * Everything "I dag" shows, for one person: today's dinner, tasks that are due (or overdue), and how much is
 * left on the shopping list. The calendars can be slow, so they are read on their own (todayEvents).
 * Works with both the signed-in client and the server client (morning push).
 */
export async function todaySummary(
  supabase: SupabaseClient,
  householdId: string,
  userId: string,
  today: string,
) {
  const tomorrow = addDays(today, 1);
  const soon = addDays(today, 14);
  const [dinnerRes, tasksRes, shoppingRes, subsRes, wishesRes, neededRes] = await Promise.all([
    supabase
      .from("meal_plan_entries")
      .select("date, title, note, recipe:recipes(id, title, total_minutes, active_minutes, tags, steps), sides:meal_plan_sides(recipe:recipes(title))")
      .eq("household_id", householdId)
      .in("date", [today, tomorrow]),
    supabase.from("tasks").select(TASK_COLUMNS).eq("household_id", householdId).is("completed_at", null).limit(300),
    supabase
      .from("shopping_items")
      .select("id", { count: "exact", head: true })
      .eq("household_id", householdId)
      .eq("checked", false),
    supabase
      .from("subscriptions")
      .select("id, name, amount_nok, billing, next_charge, binding_until")
      .eq("household_id", householdId)
      .eq("active", true),
    supabase
      .from("wishes")
      .select("id, title, last_price, last_store, target_price, deal_note, alerted_at")
      .eq("household_id", householdId)
      .eq("status", "active")
      .not("alerted_at", "is", null)
      .gte("alerted_at", new Date(Date.now() - 7 * 86_400_000).toISOString()),
    supabase
      .from("wishes")
      .select("id, title, needed_by, last_price, last_store, lowest_90d")
      .eq("household_id", householdId)
      .eq("status", "active")
      .gte("needed_by", addDays(today, -1))
      .lte("needed_by", addDays(today, 30))
      .order("needed_by"),
  ]);

  const dinners = (dinnerRes.data ?? []) as unknown as (NonNullable<Dinner> & { date: string })[];
  const tasks = ((tasksRes.data ?? []) as TaskRow[])
    .filter((t) => !t.is_private || t.created_by === userId)
    .filter((t) => {
      const b = bucketOf(t.snoozed_until ?? t.due_at, today);
      return b === "overdue" || b === "today";
    })
    .sort((a, b) => (a.snoozed_until ?? a.due_at ?? "").localeCompare(b.snoozed_until ?? b.due_at ?? ""));

  const next = dinners.find((d) => d.date === tomorrow) ?? null;
  return {
    /** Tomorrow's dish, when it must be started tonight. */
    startTonight: next && needsDayBefore(next.recipe) ? { title: next.recipe!.title, href: `/mat/oppskrifter/${next.recipe!.id}?dag=${tomorrow}` } : null,
    dinner: dinners.find((d) => d.date === today) ?? null,
    dinnerTomorrow: next,
    tasks,
    myTaskCount: tasks.filter((t) => !t.assignee_id || t.assignee_id === userId).length,
    shoppingLeft: shoppingRes.count ?? 0,
    // Monthly subscriptions renew all the time, so only the bigger ones and binding periods are shown.
    renewals: ((subsRes.data ?? []) as Renewal[])
      .map((r) => ({
        ...r,
        amount_nok: Number(r.amount_nok),
        next_charge: upcomingCharge(r.next_charge, r.billing, today),
        binding_until: r.binding_until && r.binding_until >= today ? r.binding_until : null,
      }))
      .filter((r) => (r.next_charge && r.next_charge <= soon) || (r.binding_until && r.binding_until <= soon))
      .filter((r) => r.billing !== "month" && r.billing !== "week" ? true : !!r.binding_until && r.binding_until <= soon),
    priceAlerts: ((wishesRes.data ?? []) as PriceAlert[]).map((w) => ({ ...w, last_price: w.last_price === null ? null : Number(w.last_price) })),
    // "Trengs innen" within a month.
    neededSoon: ((neededRes.data ?? []) as NeededWish[]).map((w) => ({
      ...w,
      last_price: w.last_price === null ? null : Number(w.last_price),
      lowest_90d: w.lowest_90d === null ? null : Number(w.lowest_90d),
    })),
  };
}

/** Calendar events today and tomorrow. Needs the server client. */
export async function todayEvents(admin: SupabaseClient, householdId: string, today: string) {
  const tomorrow = addDays(today, 1);
  const events = await householdEvents(admin, householdId, today, tomorrow).catch(() => [] as HouseholdEvent[]);
  return {
    today: events.filter((e) => isOnDay(e, today)),
    tomorrow: events.filter((e) => isOnDay(e, tomorrow) && !isOnDay(e, today)),
  };
}

type Renewal = { id: string; name: string; amount_nok: number; billing: Billing; next_charge: string | null; binding_until: string | null };
type NeededWish = { id: string; title: string; needed_by: string; last_price: number | null; last_store: string | null; lowest_90d: number | null };
type PriceAlert = { id: string; title: string; last_price: number | null; last_store: string | null; target_price: number | null; deal_note: string | null; alerted_at: string };

/** The next step in the week's shop, for «I dag»: the menu to approve, or the list to order. Null when there is nothing to do. */
export async function weekShop(supabase: SupabaseClient, householdId: string, today: string) {
  const week = await shopWeek(supabase, householdId, today);
  const { data: plan } = await supabase
    .from("meal_plans")
    .select("status, entries:meal_plan_entries(id)")
    .eq("household_id", householdId)
    .eq("week_start", week)
    .maybeSingle();
  const dinners = (plan?.entries as unknown[] | undefined)?.length ?? 0;
  if (!plan || !dinners) return null;
  const when = week === mondayOf(today) ? "denne uka" : "neste uke";
  if (plan.status === "draft") return { href: "/mat", title: `Menyen for ${when} er klar`, text: `${dinners} middager. Se over og godkjenn.` };
  if (plan.status === "approved") return { href: "/handleliste", title: `Handlelisten for ${when} er klar`, text: "Se over og bestill på Oda." };
  return null;
}

export function dinnerTitle(d: Dinner) {
  return d?.recipe?.title ?? d?.title ?? null;
}
