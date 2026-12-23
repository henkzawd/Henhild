import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "@/lib/dates";
import { merchantKey } from "@/lib/bank/csv";
import { allRows } from "@/lib/supabase/all-rows";
import { regularItems, type BankVisit, type Purchase, type Staple } from "./running-low";

export const STAPLE_COLUMNS = "id, name, buy_where, store, merchant_key, interval_days, snoozed_until, muted, fixed, quantity, unit";

/** Everything "Snart tomt" needs, read for one household. Works with both the signed-in and the server client. */
export async function loadRegularItems(supabase: SupabaseClient, householdId: string, today: string) {
  const since = addDays(today, -365);
  const [log, { data: staples }, { data: items }] = await Promise.all([
    allRows<{ name: string; purchased_at: string; source: string | null }>(
      (from, to) =>
        supabase
          .from("purchase_log")
          .select("name, purchased_at, source")
          .eq("household_id", householdId)
          .gte("purchased_at", `${since}T00:00:00Z`)
          .order("purchased_at", { ascending: false })
          .order("id")
          .range(from, to),
      5000,
    ),
    supabase.from("staples").select(STAPLE_COLUMNS).eq("household_id", householdId),
    supabase.from("shopping_items").select("name").eq("household_id", householdId).eq("checked", false),
  ]);
  const stapleRows = (staples ?? []) as Staple[];

  let bankVisits: BankVisit[] = [];
  const keys = new Set(stapleRows.map((s) => s.merchant_key).filter(Boolean));
  if (keys.size) {
    const tx = await allRows<{ date: string; text: string }>(
      (from, to) =>
        supabase
          .from("bank_transactions")
          .select("date, text")
          .eq("household_id", householdId)
          .lt("amount", 0)
          .gte("date", since)
          .order("date", { ascending: false })
          .order("id")
          .range(from, to),
      10_000,
    );
    bankVisits = tx
      .map((t) => ({ merchantKey: merchantKey(t.text), day: t.date }))
      .filter((v) => keys.has(v.merchantKey));
  }

  const purchases: Purchase[] = log.map((r) => ({
    name: r.name,
    // Oslo day of the purchase.
    day: new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo" }).format(new Date(r.purchased_at)),
    source: r.source ?? null,
  }));
  return regularItems({ purchases, bankVisits, staples: stapleRows, onList: (items ?? []).map((i) => i.name as string), today });
}

export async function loadRunningLow(supabase: SupabaseClient, householdId: string, today: string, limit = 8) {
  return (await loadRegularItems(supabase, householdId, today)).filter((i) => i.due).slice(0, limit);
}
