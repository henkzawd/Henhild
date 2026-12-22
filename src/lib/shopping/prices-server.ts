import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { mondayOf, addDays } from "@/lib/dates";
import { normalizeName } from "./running-low";
import { ITEM_PRICE_COLUMNS, toBase, type ItemPrice } from "./prices";

/** Estimates older than this are asked for again; prices from Oda are renewed with every order. */
const ESTIMATE_DAYS = 90;

export async function loadPrices(supabase: SupabaseClient, householdId: string): Promise<ItemPrice[]> {
  const { data } = await supabase.from("item_prices").select(ITEM_PRICE_COLUMNS).eq("household_id", householdId).order("updated_at", { ascending: false }).limit(1000);
  const oldest = new Date(Date.now() - ESTIMATE_DAYS * 86_400_000).toISOString();
  return ((data ?? []) as ItemPrice[])
    .filter((p) => p.source === "oda" || p.updated_at >= oldest)
    .map((p) => ({ ...p, pack_price: p.pack_price === null ? null : Number(p.pack_price), pack_amount: p.pack_amount === null ? null : Number(p.pack_amount) }));
}

export type NewPrice = { name: string; base: string; product: string | null; packPrice: number | null; packAmount: number | null; source: "oda" | "anslag" };

/** Remembers prices. A guess never replaces what Oda actually charged. */
export async function savePrices(admin: SupabaseClient, householdId: string, prices: NewPrice[]) {
  if (!prices.length) return;
  const rows = new Map<string, Record<string, unknown>>();
  for (const p of prices) {
    const item_key = normalizeName(p.name);
    if (!item_key) continue;
    rows.set(`${item_key}|${p.base}`, {
      household_id: householdId,
      item_key,
      unit_base: p.base,
      product: p.product?.slice(0, 160) ?? null,
      pack_price: p.packPrice,
      pack_amount: p.packAmount && p.packAmount > 0 ? p.packAmount : null,
      source: p.source,
      updated_at: new Date().toISOString(),
    });
  }
  let list = [...rows.values()];
  if (list.some((r) => r.source === "anslag")) {
    const { data } = await admin
      .from("item_prices")
      .select("item_key, unit_base")
      .eq("household_id", householdId)
      .eq("source", "oda")
      .in("item_key", [...new Set(list.map((r) => r.item_key as string))]);
    const known = new Set((data ?? []).map((r) => `${r.item_key}|${r.unit_base}`));
    list = list.filter((r) => r.source === "oda" || !known.has(`${r.item_key}|${r.unit_base}`));
  }
  if (list.length) await admin.from("item_prices").upsert(list, { onConflict: "household_id,item_key,unit_base" });
}

/** One line in an Oda cart, matched to a name on our list. */
export type CartLine = { name: string; product: string | null; count: number; price: number; packAmount: number | null; packUnit: string | null };

/**
 * Prices from an Oda cart. They are saved the way Oda sells the thing (1000 g onions), and also the way the list
 * measures it (2 stk), so the next sum is right without a new guess.
 */
export function pricesFromCart(
  lines: CartLine[],
  onList: { name: string; quantity: number | null; unit: string | null }[],
  known: ItemPrice[],
): NewPrice[] {
  const out: NewPrice[] = [];
  for (const l of lines) {
    if (!(l.price > 0)) continue;
    const pack = toBase(l.packAmount, l.packUnit);
    out.push({ name: l.name, base: pack.base, product: l.product, packPrice: l.price, packAmount: pack.amount, source: "oda" });
    const item = onList.find((i) => normalizeName(i.name) === normalizeName(l.name));
    if (!item) continue;
    const need = toBase(item.quantity, item.unit);
    if (need.base === pack.base) continue;
    const before = known.find((p) => p.item_key === normalizeName(l.name) && p.unit_base === need.base && p.pack_amount);
    out.push({
      name: l.name,
      base: need.base,
      product: l.product,
      packPrice: l.price,
      packAmount: need.amount === null ? null : (before?.pack_amount ?? need.amount / Math.max(1, l.count)),
      source: "oda",
    });
  }
  return out;
}

export type FoodSettings = { weekGoal: number; diet: string | null };
export async function foodSettings(supabase: SupabaseClient, householdId: string): Promise<FoodSettings> {
  const { data } = await supabase.from("household_settings").select("week_goal_nok, diet_notes").eq("household_id", householdId).maybeSingle();
  return { weekGoal: Number(data?.week_goal_nok ?? 2000), diet: (data?.diet_notes as string | null) ?? null };
}

export type WeekKind = "besok" | "spesiell";
export async function weekKind(supabase: SupabaseClient, householdId: string, weekStart: string): Promise<WeekKind | null> {
  const { data } = await supabase.from("week_marks").select("kind").eq("household_id", householdId).eq("week_start", weekStart).maybeSingle();
  return (data?.kind as WeekKind | undefined) ?? null;
}

/**
 * The week the list is for. From Friday on (and most other days) that is next week; early in the week it is
 * this week when its menu is approved but not ordered yet.
 */
export async function shopWeek(supabase: SupabaseClient, householdId: string, today: string) {
  const thisWeek = mondayOf(today);
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (weekday >= 1 && weekday <= 4) {
    const { data } = await supabase.from("meal_plans").select("status").eq("household_id", householdId).eq("week_start", thisWeek).maybeSingle();
    if (data?.status === "approved") return thisWeek;
  }
  return addDays(thisWeek, 7);
}
