import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatDay, todayInOslo } from "@/lib/dates";
import { osloDate } from "@/lib/tasks/group";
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
  binding_until: string | null;
  binding_task_id: string | null;
  owner_id: string | null;
  active: boolean;
  source: string;
};

export const SUBSCRIPTION_COLUMNS =
  "id, household_id, name, amount_nok, billing, next_charge, category, notes, remind_before_renewal, reminder_task_id, binding_until, binding_task_id, owner_id, active, source";

export function monthlyAmount(amount: number, billing: Billing) {
  return amount * PER_MONTH[billing];
}

export function isBilling(v: unknown): v is Billing {
  return typeof v === "string" && v in PER_MONTH;
}

/** The date n billing periods after a date. Counted from the first date, so "den 31." comes back after February. */
function chargeAfter(date: string, billing: Billing, n: number) {
  if (billing === "week") return addDays(date, 7 * n);
  const months = { month: 1, quarter: 3, halfyear: 6, year: 12 }[billing] * n;
  const [y, m, day] = date.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

/**
 * The first charge on or after a day. The saved date is a day it was (or will be) charged and is never moved, so
 * everything that shows "neste trekk" goes through here.
 */
export function upcomingCharge(saved: string | null, billing: Billing, from: string) {
  if (!saved) return null;
  for (let n = 0; n < 3000; n++) {
    const d = chargeAfter(saved, billing, n);
    if (d >= from) return d;
  }
  return null;
}

export const kr = (n: number) => `${Math.round(n).toLocaleString("nb-NO")} kr`;

const REMIND_DAYS = 14;

/** Creates, moves or removes one reminder task linked to a subscription. */
async function syncTask(
  supabase: SupabaseClient,
  sub: Subscription,
  column: "reminder_task_id" | "binding_task_id",
  task: { title: string; notes: string; day: string; recurrence: string; interval: number } | null,
) {
  const existing = sub[column];
  if (!task) {
    if (existing) {
      await supabase.from("tasks").delete().eq("id", existing);
      await supabase.from("subscriptions").update({ [column]: null }).eq("id", sub.id);
    }
    return;
  }
  const [year, month, day] = task.day.split("-").map(Number);
  const row = {
    household_id: sub.household_id,
    title: task.title,
    notes: task.notes,
    due_at: fromOsloParts({ year, month, day, hour: 18, minute: 0 }).toISOString(),
    recurrence: task.recurrence,
    recurrence_interval: task.interval,
    assignee_id: sub.owner_id,
    remind: true,
  };
  if (existing) {
    const { data: before } = await supabase.from("tasks").select("due_at").eq("id", existing).maybeSingle();
    // Only a new date starts the reminder over; a corrected price or name doesn't.
    const moved = !before?.due_at || Date.parse(before.due_at as string) !== Date.parse(row.due_at);
    const { data } = await supabase
      .from("tasks")
      .update({ ...row, ...(moved ? { completed_at: null, notified_at: null, snoozed_until: null, month_day: null } : {}) })
      .eq("id", existing)
      .select("id");
    if (data?.length) return;
  }
  const { data: created } = await supabase.from("tasks").insert(row).select("id").single();
  if (created) await supabase.from("subscriptions").update({ [column]: created.id }).eq("id", sub.id);
}

const longDate = (d: string) => formatDay(d, { day: "numeric", month: "long" });

/**
 * Reminders two weeks ahead, so there is time to cancel:
 * - before each renewal of quarterly, half-yearly and yearly subscriptions;
 * - before the binding period ends (once).
 */
export async function syncRenewalTask(supabase: SupabaseClient, sub: Subscription, today = todayInOslo()) {
  const renews = sub.billing === "year" || sub.billing === "halfyear" || sub.billing === "quarter";
  let charge = upcomingCharge(sub.next_charge, sub.billing, today);
  if (charge && sub.reminder_task_id && addDays(charge, -REMIND_DAYS) <= today) {
    const { data: task } = await supabase.from("tasks").select("due_at").eq("id", sub.reminder_task_id).maybeSingle();
    // Already dealt with for this renewal (the task has moved on), so keep it at the one after.
    if (task?.due_at && osloDate(task.due_at as string) > today) charge = upcomingCharge(sub.next_charge, sub.billing, addDays(charge, 1));
  }
  const wantsRenewal = sub.active && sub.remind_before_renewal && !!charge && renews;
  await syncTask(
    supabase,
    sub,
    "reminder_task_id",
    wantsRenewal
      ? {
          title: `Fornyes snart: ${sub.name} (${kr(sub.amount_nok)})`,
          // The task repeats by itself, so only a yearly one can name the day.
          notes: `${sub.billing === "year" ? `Trekkes ${longDate(charge!)}` : "Trekkes om to uker"}. Si opp før den tid hvis dere ikke vil fortsette.`,
          day: addDays(charge!, -REMIND_DAYS),
          recurrence: sub.billing === "year" ? "yearly" : "monthly",
          interval: sub.billing === "year" ? 1 : sub.billing === "halfyear" ? 6 : 3,
        }
      : null,
  );
  const wantsBinding = sub.active && !!sub.binding_until;
  await syncTask(
    supabase,
    sub,
    "binding_task_id",
    wantsBinding
      ? {
          title: `Bindingstiden går ut: ${sub.name}`,
          notes: `Bindingen slutter ${longDate(sub.binding_until!)}. Sjekk om det finnes et billigere tilbud, eller si opp.`,
          day: addDays(sub.binding_until!, -REMIND_DAYS),
          recurrence: "none",
          interval: 1,
        }
      : null,
  );
}

/** One yearly task for the whole household: go through all subscriptions in January. */
export async function ensureYearlyReview(supabase: SupabaseClient, householdId: string, today: string) {
  const { data: settings } = await supabase
    .from("household_settings")
    .select("review_task_id")
    .eq("household_id", householdId)
    .maybeSingle();
  if (settings?.review_task_id) {
    const { data } = await supabase.from("tasks").select("id").eq("id", settings.review_task_id).maybeSingle();
    if (data) return;
  }
  const [y] = today.split("-").map(Number);
  const day = `${today >= `${y}-01-15` ? y + 1 : y}-01-15`;
  const { data: task } = await supabase
    .from("tasks")
    .insert({
      household_id: householdId,
      title: "Gå gjennom abonnementene",
      notes: "Bruker vi alt vi betaler for? Åpne Abonnementer i appen og vurder hvert av dem.",
      due_at: fromOsloParts({ year: Number(day.slice(0, 4)), month: 1, day: 15, hour: 19, minute: 0 }).toISOString(),
      recurrence: "yearly",
      recurrence_interval: 1,
      remind: true,
    })
    .select("id")
    .single();
  if (task) {
    await supabase.from("household_settings").upsert({ household_id: householdId, review_task_id: task.id });
  }
}
