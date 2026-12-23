import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { monthlyAmount, type Billing } from "@/lib/subscriptions";
import { allRows } from "@/lib/supabase/all-rows";
import { monthReports, type MonthReport } from "./categories";

export type BudgetSettings = { income_nok: number | null; savings_goal_nok: number | null; limits: Record<string, number> };

/** Everything the budget page and the advice need: settings, month reports (newest first) and subscriptions. */
export async function loadBudget(supabase: SupabaseClient, householdId: string) {
  const since = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
  const rows = (
    await allRows<{ date: string; text: string; amount: number }>((from, to) =>
      supabase
        .from("bank_transactions")
        .select("date, text, amount")
        .eq("household_id", householdId)
        .gte("date", since)
        .order("date")
        .order("id")
        .range(from, to),
    )
  ).map((r) => ({ ...r, amount: Number(r.amount) }));
  const [{ data: settings }, { data: overrides }, { data: subs }] = await Promise.all([
    supabase.from("budget_settings").select("income_nok, savings_goal_nok, limits").eq("household_id", householdId).maybeSingle(),
    supabase.from("bank_merchant_categories").select("merchant_key, category").eq("household_id", householdId),
    supabase.from("subscriptions").select("name, amount_nok, billing").eq("household_id", householdId).eq("active", true),
  ]);
  const overrideMap = new Map((overrides ?? []).map((o) => [o.merchant_key as string, o.category as string]));
  const subscriptions = (subs ?? []).map((s) => ({
    name: s.name as string,
    perMonth: Math.round(monthlyAmount(Number(s.amount_nok), s.billing as Billing)),
  }));
  return {
    settings: {
      income_nok: settings?.income_nok == null ? null : Number(settings.income_nok),
      savings_goal_nok: settings?.savings_goal_nok == null ? null : Number(settings.savings_goal_nok),
      limits: (settings?.limits ?? {}) as Record<string, number>,
    } satisfies BudgetSettings,
    months: monthReports(rows, overrideMap) as MonthReport[],
    subscriptions: subscriptions.sort((a, b) => b.perMonth - a.perMonth),
    subscriptionsPerMonth: subscriptions.reduce((s, x) => s + x.perMonth, 0),
    transactionCount: rows.length,
  };
}
export type Budget = Awaited<ReturnType<typeof loadBudget>>;

/** Income used for the month: what they told us, or what came in on the account. */
export function monthIncome(budget: Budget, m: MonthReport) {
  return budget.settings.income_nok ?? Math.round(m.incomeFromBank);
}
