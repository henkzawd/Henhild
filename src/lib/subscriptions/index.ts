import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatDay } from "@/lib/dates";
import { fromOsloParts } from "@/lib/tasks/recurrence";

export type Billing = "week" | "month" | "quarter" | "halfyear" | "year";

export const BILLING_LABELS: Record<Billing, string> = {
  week: "per uke",
  month: "per måned",
  quarter: "per kvartal",
  halfyear: "hvert halvår",
  year: "per år",
};

const PER_MONTH: Record<Billing, number> = { week: 52 / 12, month: 1, quarter: 1 / 3, halfyear: 1 / 6, year: 1 / 12 };

export type Subscription = {
  id: string;
  household_id: string;
  name: string;
  amount_nok: number;
  billing: Billing;
  next_charge: string | null;
  category: string | null;
  notes: string | null;
  remind_before_renewal: boolean;
  reminder_task_id: string | null;
  active: boolean;
  source: string;
};

export const SUBSCRIPTION_COLUMNS =
  "id, household_id, name, amount_nok, billing, next_charge, category, notes, remind_before_renewal, reminder_task_id, active, source";

export function monthlyAmount(amount: number, billing: Billing) {
  return amount * PER_MONTH[billing];
}

export function isBilling(v: unknown): v is Billing {
  return typeof v === "string" && v in PER_MONTH;
}

/** The next charge after the last one we saw, moved forward until it is today or later. */
export function nextChargeFrom(lastDate: string, billing: Billing, today: string) {
  const step = (d: string) => {
    if (billing === "week") return addDays(d, 7);
    const months = { month: 1, quarter: 3, halfyear: 6, year: 12 }[billing];
    const [y, m, day] = d.split("-").map(Number);
    const target = new Date(Date.UTC(y, m - 1 + months, 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, last));
    return target.toISOString().slice(0, 10);
  };
  let d = step(lastDate);
  for (let i = 0; i < 600 && d < today; i++) d = step(d);
  return d;
}

export const kr = (n: number) => `${Math.round(n).toLocaleString("nb-NO")} kr`;

/**
 * Half-yearly and yearly subscriptions get a task a week before they renew, so there is time to
 * cancel. The task repeats with the subscription and disappears when it is stopped or deleted.
 */
export async function syncRenewalTask(supabase: SupabaseClient, sub: Subscription) {
  const wants = sub.active && sub.remind_before_renewal && !!sub.next_charge && (sub.billing === "year" || sub.billing === "halfyear");
  if (!wants) {
    if (sub.reminder_task_id) {
      await supabase.from("tasks").delete().eq("id", sub.reminder_task_id);
      await supabase.from("subscriptions").update({ reminder_task_id: null }).eq("id", sub.id);
    }
    return;
  }
  const remindDay = addDays(sub.next_charge!, -7);
  const [year, month, day] = remindDay.split("-").map(Number);
  const task = {
    household_id: sub.household_id,
    title: `Fornyes snart: ${sub.name} (${kr(sub.amount_nok)})`,
    notes: `Trekkes ${formatDay(sub.next_charge!, { day: "numeric", month: "long" })}. Si opp før den tid hvis dere ikke vil fortsette.`,
    due_at: fromOsloParts({ year, month, day, hour: 18, minute: 0 }).toISOString(),
    recurrence: sub.billing === "year" ? "yearly" : "monthly",
    recurrence_interval: sub.billing === "year" ? 1 : 6,
    remind: true,
    completed_at: null,
    notified_at: null,
    snoozed_until: null,
  };
  if (sub.reminder_task_id) {
    const { data } = await supabase.from("tasks").update(task).eq("id", sub.reminder_task_id).select("id");
    if (data?.length) return;
  }
  const { data: created } = await supabase.from("tasks").insert(task).select("id").single();
  if (created) await supabase.from("subscriptions").update({ reminder_task_id: created.id }).eq("id", sub.id);
}
