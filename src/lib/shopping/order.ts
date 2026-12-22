import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, todayInOslo } from "@/lib/dates";
import { listCost, priceBook } from "./prices";
import { loadPrices, pricesFromCart, savePrices, shopWeek, type CartLine } from "./prices-server";
import { normalizeName } from "./running-low";
import { mainListId } from "./server";

type Ctx = { admin: SupabaseClient; householdId: string; userId: string };

export type OpenItem = { id: string; name: string; quantity: number | null; unit: string | null; optional: boolean; meal_plan_id: string | null };

/** Names bought in a shop of their own (bread at the bakery): never part of the Oda order or its sum. */
export async function boughtElsewhere(supabase: SupabaseClient, householdId: string) {
  const { data } = await supabase.from("staples").select("name").eq("household_id", householdId).eq("buy_where", "butikk");
  return new Set((data ?? []).map((s) => normalizeName(s.name as string)));
}

async function openItems(ctx: Ctx) {
  const listId = await mainListId(ctx.admin, ctx.householdId);
  const { data } = await ctx.admin
    .from("shopping_items")
    .select("id, name, quantity, unit, optional, meal_plan_id")
    .eq("household_id", ctx.householdId)
    .eq("list_id", listId ?? "")
    .eq("checked", false);
  return ((data ?? []) as OpenItem[]).map((i) => ({ ...i, quantity: i.quantity === null ? null : Number(i.quantity) }));
}

/** What the Oda order would cost now. */
export async function orderEstimate(ctx: Ctx) {
  const [items, prices, elsewhere] = await Promise.all([openItems(ctx), loadPrices(ctx.admin, ctx.householdId), boughtElsewhere(ctx.admin, ctx.householdId)]);
  return listCost(items.filter((i) => !i.optional && !elsewhere.has(normalizeName(i.name))), priceBook(prices));
}

export type Order = { id: string; status: "kurv" | "bestilt"; ordered_on: string | null; total: number; not_found: string[]; created_at: string; updated_at: string };
const ORDER_COLUMNS = "id, status, ordered_on, total_nok, not_found, created_at, updated_at";
const toOrder = (r: Record<string, unknown>): Order => ({
  id: r.id as string,
  status: r.status as Order["status"],
  ordered_on: r.ordered_on as string | null,
  total: Math.round(Number(r.total_nok)),
  not_found: (r.not_found as string[]) ?? [],
  created_at: r.created_at as string,
  updated_at: r.updated_at as string,
});

/** The cart Claude has filled but nobody has marked "Bestilt" yet (three days at most, then it is forgotten). */
export async function pendingCart(supabase: SupabaseClient, householdId: string): Promise<Order | null> {
  const { data } = await supabase
    .from("grocery_orders")
    .select(ORDER_COLUMNS)
    .eq("household_id", householdId)
    .eq("status", "kurv")
    .gte("updated_at", new Date(Date.now() - 3 * 86_400_000).toISOString())
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? toOrder(data) : null;
}

/** An order from the last few hours, so "Bestilt" can be undone. */
export async function recentOrder(supabase: SupabaseClient, householdId: string): Promise<Order | null> {
  const { data } = await supabase
    .from("grocery_orders")
    .select(ORDER_COLUMNS)
    .eq("household_id", householdId)
    .eq("status", "bestilt")
    .gte("updated_at", new Date(Date.now() - UNDO_HOURS * 3_600_000).toISOString())
    .gte("ordered_on", addDays(todayInOslo(), -1)) // correcting an old sum doesn't bring back "Angre"
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? toOrder(data) : null;
}
const UNDO_HOURS = 12;

/** Claude has filled the Oda cart: remember the real prices and the total until someone taps "Bestilt". */
export async function saveCart(ctx: Ctx, cart: { total: number; lines: CartLine[]; notFound: string[] }) {
  const [items, prices, pending] = await Promise.all([openItems(ctx), loadPrices(ctx.admin, ctx.householdId), pendingCart(ctx.admin, ctx.householdId)]);
  const learned = pricesFromCart(cart.lines, items, prices);
  await savePrices(ctx.admin, ctx.householdId, learned);
  const row = { total_nok: cart.total, not_found: cart.notFound.slice(0, 60) };
  const { error } = pending
    ? await ctx.admin.from("grocery_orders").update(row).eq("id", pending.id)
    : await ctx.admin.from("grocery_orders").insert({ ...row, household_id: ctx.householdId, created_by: ctx.userId });
  if (error) return null;
  return { prices: cart.lines.length };
}

/**
 * "Bestilt": the ordered lines leave the list (kept as bought, so "Snart tomt" learns from them), the sum is
 * saved, and the menu counts as shopped. What Oda didn't have, and what is bought elsewhere, stays on the list.
 */
export async function completeOrder(ctx: Ctx, total: number, today = todayInOslo()) {
  const { admin, householdId } = ctx;
  const [items, pending, elsewhere, estimate, week] = await Promise.all([
    openItems(ctx),
    pendingCart(admin, householdId),
    boughtElsewhere(admin, householdId),
    orderEstimate(ctx),
    shopWeek(admin, householdId, today),
  ]);
  const missing = new Set((pending?.not_found ?? []).map(normalizeName));
  const ordered = items.filter((i) => !i.optional && !missing.has(normalizeName(i.name)) && !elsewhere.has(normalizeName(i.name)));
  if (!ordered.length) return null;

  // Menus whose ingredients were in this order.
  const planIds = [...new Set(items.map((i) => i.meal_plan_id).filter((x): x is string => !!x))];
  const { data: plans } = planIds.length
    ? await admin.from("meal_plans").select("id").in("id", planIds).eq("household_id", householdId).eq("status", "approved")
    : { data: [] };
  const shopped = (plans ?? []).map((p) => p.id as string);

  // "Kan droppes" lines from the menu are no longer interesting; a copy is kept for "Angre".
  const droppedIds = items.filter((i) => i.optional).map((i) => i.id);
  const { data: dropped } = droppedIds.length ? await admin.from("shopping_items").select("*").in("id", droppedIds) : { data: [] };

  const row = {
    status: "bestilt",
    week_start: week,
    ordered_on: today,
    total_nok: total,
    estimate_nok: estimate.total,
    dropped_items: dropped ?? [],
    plan_ids: shopped,
    created_by: ctx.userId,
  };
  const { data: order, error } = pending
    ? await admin.from("grocery_orders").update(row).eq("id", pending.id).eq("status", "kurv").select("id").maybeSingle()
    : await admin.from("grocery_orders").insert({ ...row, household_id: householdId }).select("id").single();
  if (error || !order) return null; // Also when the other phone tapped "Bestilt" a moment ago.

  const { data: taken, error: itemsError } = await admin
    .from("shopping_items")
    .update({ checked: true, checked_by: ctx.userId, order_id: order.id })
    .in("id", ordered.map((i) => i.id))
    .eq("checked", false)
    .select("id");
  // Nothing left to tick off: the other phone was a moment faster, so don't count the order twice.
  if (itemsError || !taken.length) {
    await admin.from("grocery_orders").delete().eq("id", order.id);
    return null;
  }
  if (droppedIds.length) await admin.from("shopping_items").delete().in("id", droppedIds);
  if (shopped.length) await admin.from("meal_plans").update({ status: "shopped" }).in("id", shopped);
  return { id: order.id as string, count: ordered.length, left: items.filter((i) => !i.optional).length - ordered.length };
}

/** "Angre" after "Bestilt": everything back on the list, and the sum is taken out of the month. */
export async function undoOrder(ctx: Ctx, orderId: string) {
  const { admin, householdId } = ctx;
  const { data: order } = await admin
    .from("grocery_orders")
    .select("id, total_nok, estimate_nok, dropped_items, plan_ids")
    .eq("id", orderId)
    .eq("household_id", householdId)
    .eq("status", "bestilt")
    .gte("updated_at", new Date(Date.now() - UNDO_HOURS * 3_600_000).toISOString())
    .gte("ordered_on", addDays(todayInOslo(), -1)) // correcting an old sum doesn't bring back "Angre"
    .maybeSingle();
  if (!order) return false;
  await admin.from("shopping_items").update({ checked: false, order_id: null }).eq("household_id", householdId).eq("order_id", orderId);
  const dropped = (order.dropped_items ?? []) as Record<string, unknown>[];
  if (dropped.length) await admin.from("shopping_items").upsert(dropped, { onConflict: "id" });
  const plans = (order.plan_ids ?? []) as string[];
  if (plans.length) await admin.from("meal_plans").update({ status: "approved" }).in("id", plans).eq("household_id", householdId).eq("status", "shopped");
  // Just the app's own estimate: worked out again from the list. A sum from the Oda cart (or typed in) is kept for next time.
  if (Math.round(Number(order.total_nok)) === Math.round(Number(order.estimate_nok))) {
    await admin.from("grocery_orders").delete().eq("id", orderId);
    return true;
  }
  await admin.from("grocery_orders").update({ status: "kurv", ordered_on: null, dropped_items: [], plan_ids: [] }).eq("id", orderId);
  return true;
}

/** What is already ordered for a week, so a second, small order is seen as part of it. */
export async function orderedForWeek(supabase: SupabaseClient, householdId: string, weekStart: string) {
  const { data } = await supabase.from("grocery_orders").select("total_nok").eq("household_id", householdId).eq("status", "bestilt").eq("week_start", weekStart);
  return Math.round((data ?? []).reduce((s, o) => s + Number(o.total_nok), 0));
}

export type MonthOrder = { id: string; ordered_on: string; total: number };
/** Orders marked "Bestilt" in a month ("2027-01"), newest first. */
export async function monthOrders(supabase: SupabaseClient, householdId: string, month: string): Promise<MonthOrder[]> {
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const { data } = await supabase
    .from("grocery_orders")
    .select("id, ordered_on, total_nok")
    .eq("household_id", householdId)
    .eq("status", "bestilt")
    .gte("ordered_on", `${month}-01`)
    .lt("ordered_on", next)
    .order("ordered_on", { ascending: false });
  return (data ?? []).map((o) => ({ id: o.id as string, ordered_on: o.ordered_on as string, total: Math.round(Number(o.total_nok)) }));
}
