import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "@/lib/dates";
import { TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";
import { bucketOf } from "@/lib/tasks/group";
import { householdEvents, type HouseholdEvent } from "@/lib/calendar/server";
import { isOnDay } from "@/lib/calendar/parse";

export type Dinner = {
  title: string;
  note: string | null;
  recipe: { id: string; title: string; total_minutes: number | null; active_minutes: number | null } | null;
} | null;

/**
 * Everything "I dag" shows, for one person: today's dinner, tasks that are due (or overdue),
 * calendar events today and tomorrow, and how much is left on the shopping list.
 * Works with both the signed-in client and the server client (morning push).
 */
export async function todaySummary(
  supabase: SupabaseClient,
  calendarClient: SupabaseClient,
  householdId: string,
  userId: string,
  today: string,
) {
  const tomorrow = addDays(today, 1);
  const [dinnerRes, tasksRes, shoppingRes, events] = await Promise.all([
    supabase
      .from("meal_plan_entries")
      .select("date, title, note, recipe:recipes(id, title, total_minutes, active_minutes)")
      .eq("household_id", householdId)
      .in("date", [today, tomorrow]),
    supabase.from("tasks").select(TASK_COLUMNS).eq("household_id", householdId).is("completed_at", null).limit(300),
    supabase
      .from("shopping_items")
      .select("id", { count: "exact", head: true })
      .eq("household_id", householdId)
      .eq("checked", false),
    householdEvents(calendarClient, householdId, today, tomorrow).catch(() => [] as HouseholdEvent[]),
  ]);

  const dinners = (dinnerRes.data ?? []) as unknown as (NonNullable<Dinner> & { date: string })[];
  const tasks = ((tasksRes.data ?? []) as TaskRow[])
    .filter((t) => !t.is_private || t.created_by === userId)
    .filter((t) => {
      const b = bucketOf(t.snoozed_until ?? t.due_at, today);
      return b === "overdue" || b === "today";
    })
    .sort((a, b) => (a.snoozed_until ?? a.due_at ?? "").localeCompare(b.snoozed_until ?? b.due_at ?? ""));

  return {
    dinner: dinners.find((d) => d.date === today) ?? null,
    dinnerTomorrow: dinners.find((d) => d.date === tomorrow) ?? null,
    tasks,
    myTaskCount: tasks.filter((t) => !t.assignee_id || t.assignee_id === userId).length,
    eventsToday: events.filter((e) => isOnDay(e, today)),
    eventsTomorrow: events.filter((e) => isOnDay(e, tomorrow) && !isOnDay(e, today)),
    shoppingLeft: shoppingRes.count ?? 0,
  };
}

export function dinnerTitle(d: Dinner) {
  return d?.recipe?.title ?? d?.title ?? null;
}
