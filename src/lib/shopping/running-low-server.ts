import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "@/lib/dates";
import { merchantKey } from "@/lib/bank/csv";
import { regularItems, type BankVisit, type Purchase, type Staple } from "./running-low";

export const STAPLE_COLUMNS = "id, name, buy_where, store, merchant_key, interval_days, snoozed_until, muted, fixed, quantity, unit";

/** Everything "Snart tomt" needs, read for one household. Works with both the signed-in and the server client. */
export async function loadRegularItems(supabase: SupabaseClient, householdId: string, today: string) {
  const since = addDays(today, -365);
  const [{ data: log }, { data: staples }, { data: items }] = await Promise.all([
    supabase
      .from("purchase_log")
      .select("name, purchased_at, source")
      .eq("household_id", householdId)
      .gte("purchased_at", `${since}T00:00:00Z`)
      .order("purchased_at", { ascending: false })
      .limit(5000),
    supabase.from("staples").select(STAPLE_COLUMNS).eq("household_id", householdId),
    supabase.from("shopping_items").select("name").eq("household_id", householdId).eq("checked", false),
  ]);
  const stapleRows = (staples ?? []) as Staple[];

  let bankVisits: BankVisit[] = [];
  const keys = new Set(stapleRows.map((s) => s.merchant_key).filter(Boolean));
  if (keys.size) {
    const { data: tx } = await supabase
      .from("bank_transactions")
      .select("date, text")
      .eq("household_id", householdId)
      .lt("amount", 0)
      .gte("date", since)
      .limit(10000);
    bankVisits = (tx ?? [])
      .map((t) => ({ merchantKey: merchantKey(t.text as string), day: t.date as string }))
      .filter((v) => keys.has(v.merchantKey));
  }

  const purchases: Purchase[] = (log ?? []).map((r) => ({
    name: r.name as string,
    // Oslo day of the purchase.
    day: new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo" }).format(new Date(r.purchased_at as string)),
    source: (r.source as string | null) ?? null,
  }));
  return regularItems({ purchases, bankVisits, staples: stapleRows, onList: (items ?? []).map((i) => i.name as string), today });
}

export async function loadRunningLow(supabase: SupabaseClient, householdId: string, today: string, limit = 8) {
  return (await loadRegularItems(supabase, householdId, today)).filter((i) => i.due).slice(0, limit);
}
