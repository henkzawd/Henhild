import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "@/lib/dates";
import { osloDate } from "@/lib/tasks/group";
import { householdEvents, type HouseholdEvent } from "@/lib/calendar/server";
import { allRows } from "@/lib/supabase/all-rows";
import { monthReports } from "@/lib/budget/categories";
import { monthlyAmount, upcomingCharge, type Billing } from "@/lib/subscriptions";

/**
 * The week ahead for one person: dinners, tasks, evening plans, subscriptions that are charged, and how the
 * month's money is going. Used by the Sunday push and the "Uka" page.
 */
export async function weekSummary(admin: SupabaseClient, householdId: string, userId: string, weekStart: string, today: string) {
  const weekEnd = addDays(weekStart, 6);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [plan, tasks, events, subs, tx, overrides, settings] = await Promise.all([
    admin
      .from("meal_plans")
      .select("status, entries:meal_plan_entries(date, title, adults, children, note, recipe:recipes(id, title, total_minutes))")
      .eq("household_id", householdId)
      .eq("week_start", weekStart)
      .maybeSingle(),
    admin
      .from("tasks")
      .select("id, title, due_at, snoozed_until, assignee_id, is_private, created_by")
      .eq("household_id", householdId)
      .is("completed_at", null)
      .limit(300),
    householdEvents(admin, householdId, weekStart, weekEnd).catch(() => [] as HouseholdEvent[]),
    admin.from("subscriptions").select("name, amount_nok, billing, next_charge").eq("household_id", householdId).eq("active", true),
    allRows<{ date: string; text: string; amount: number }>((from, to) =>
      admin.from("bank_transactions").select("date, text, amount").eq("household_id", householdId).gte("date", monthStart).order("date").order("id").range(from, to),
    ),
    admin.from("bank_merchant_categories").select("merchant_key, category").eq("household_id", householdId),
    admin.from("budget_settings").select("limits, savings_goal_nok, income_nok").eq("household_id", householdId).maybeSingle(),
  ]);

  type Entry = { date: string; title: string | null; adults: number; children: number; note: string | null; recipe: { id: string; title: string; total_minutes: number | null } | null };
  const entries = (((plan.data?.entries ?? []) as unknown as Entry[]) ?? []).sort((a, b) => a.date.localeCompare(b.date));
  const dinners = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart, i);
    const e = entries.find((x) => x.date === date);
    return { date, title: e ? (e.recipe?.title ?? e.title ?? "Middag") : null, recipeId: e?.recipe?.id ?? null, minutes: e?.recipe?.total_minutes ?? null, note: e?.note ?? null };
  });

  type Task = { id: string; title: string; due_at: string | null; snoozed_until: string | null; assignee_id: string | null; is_private: boolean; created_by: string };
  const weekTasks = ((tasks.data ?? []) as Task[])
    .filter((t) => !t.is_private || t.created_by === userId)
    .map((t) => ({ ...t, day: t.snoozed_until ?? t.due_at ? osloDate((t.snoozed_until ?? t.due_at)!) : null }))
    .filter((t) => t.day && t.day >= weekStart && t.day <= weekEnd)
    .sort((a, b) => a.day!.localeCompare(b.day!));

  const evenings = events.filter((e) => e.time === null || e.time >= "15:00" || e.endDate > e.startDate);
  const charges = (subs.data ?? [])
    .map((s) => ({ ...s, date: upcomingCharge(s.next_charge as string | null, s.billing as Billing, weekStart) }))
    .filter((s) => s.date && s.date <= weekEnd)
    .map((s) => ({ name: s.name as string, amount: Math.round(Number(s.amount_nok)), date: s.date!, perMonth: Math.round(monthlyAmount(Number(s.amount_nok), s.billing as Billing)) }));

  const [month] = monthReports(
    tx.map((t) => ({ ...t, amount: Number(t.amount) })),
    new Map((overrides.data ?? []).map((o) => [o.merchant_key as string, o.category as string])),
  );
  const limits = (settings.data?.limits ?? {}) as Record<string, number>;
  const money = month
    ? {
        month: month.month,
        spent: Math.round(month.spent),
        lastDate: tx.reduce((m, t) => (t.date > m ? t.date : m), ""),
        categories: Object.entries(month.byCategory)
          .map(([name, spent]) => ({ name, spent: Math.round(spent), limit: limits[name] ?? null }))
          .sort((a, b) => b.spent - a.spent),
      }
    : null;

  return {
    weekStart,
    planStatus: (plan.data?.status as string | undefined) ?? null,
    dinners,
    tasks: weekTasks.map((t) => ({ id: t.id, title: t.title, day: t.day!, mine: !t.assignee_id || t.assignee_id === userId })),
    evenings,
    charges,
    money,
  };
}
export type WeekSummary = Awaited<ReturnType<typeof weekSummary>>;

/** One short line for the push notification. */
export function weekPushLine(w: WeekSummary) {
  const planned = w.dinners.filter((d) => d.title).length;
  const parts = [
    planned ? `${planned} middager planlagt${w.planStatus === "draft" ? " (ikke godkjent)" : ""}` : "Ingen middager planlagt ennå",
    w.tasks.length ? `${w.tasks.length} ${w.tasks.length === 1 ? "oppgave" : "oppgaver"}` : null,
    w.evenings.length ? w.evenings.slice(0, 2).map((e) => `${e.title}${e.owner ? ` (${e.owner})` : ""}`).join(", ") : null,
  ];
  const over = w.money?.categories.find((c) => c.limit && c.spent > c.limit);
  if (over) parts.push(`${over.name} er ${Math.round(over.spent - over.limit!).toLocaleString("nb-NO")} kr over grensen`);
  return parts.filter(Boolean).join(" · ");
}
