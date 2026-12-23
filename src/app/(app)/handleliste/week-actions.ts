"use server";

import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { AiUnavailable } from "@/lib/ai/run";
import { estimatePrices, suggestSavings, type Saving } from "@/lib/ai/groceries";
import { lineCost, priceBook, unpriced, type ItemPrice, type PriceLine } from "@/lib/shopping/prices";
import { foodSettings, loadPrices, type WeekKind } from "@/lib/shopping/prices-server";
import { completeOrder, orderEstimate, undoOrder } from "@/lib/shopping/order";
import { addFixedWithoutMenu } from "@/lib/shopping/server";
import { normalizeName } from "@/lib/shopping/running-low";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function context() {
  const profile = await requireProfile();
  return { admin: createAdminClient(), householdId: profile.household_id, userId: profile.id };
}

function refresh() {
  revalidatePath("/");
  revalidatePath("/handleliste");
  revalidatePath("/mat", "layout");
  revalidatePath("/budsjett");
}

/** Looks up what these lines cost, only the ones nobody has a price for. Returns all prices we know. */
export async function fillMissingPrices(lines: PriceLine[]): Promise<ItemPrice[]> {
  const ctx = await context();
  const clean = lines
    .slice(0, 150)
    .filter((l) => typeof l.name === "string" && l.name.trim())
    .map((l) => ({
      name: l.name.trim().slice(0, 100),
      quantity: typeof l.quantity === "number" && Number.isFinite(l.quantity) ? l.quantity : null,
      unit: typeof l.unit === "string" ? l.unit.slice(0, 20) : null,
    }));
  const known = await loadPrices(ctx.admin, ctx.householdId);
  const missing = unpriced(clean, priceBook(known));
  if (!missing.length) return known;
  try {
    await estimatePrices(ctx.admin, ctx, missing);
  } catch (err) {
    // The sum just says how many lines lack a price; shopping never waits for it.
    if (err instanceof AiUnavailable || err instanceof Anthropic.APIError) return known;
    throw err;
  }
  return loadPrices(ctx.admin, ctx.householdId);
}

export async function findSavings(listId: string): Promise<{ ok: true; savings: Saving[] } | { ok: false; error: string }> {
  const ctx = await context();
  const [{ data }, prices, food] = await Promise.all([
    ctx.admin.from("shopping_items").select("id, name, quantity, unit, note").eq("household_id", ctx.householdId).eq("list_id", listId).eq("checked", false).eq("optional", false),
    loadPrices(ctx.admin, ctx.householdId),
    foodSettings(ctx.admin, ctx.householdId),
  ]);
  const book = priceBook(prices);
  type Row = { id: string; name: string; quantity: number | null; unit: string | null; note: string | null };
  const items = ((data ?? []) as Row[]).map((i) => {
    const line = { ...i, quantity: i.quantity === null ? null : Number(i.quantity) };
    return { ...line, cost: lineCost(line, book) };
  });
  try {
    return { ok: true, savings: await suggestSavings(ctx.admin, ctx, items, food.diet) };
  } catch (err) {
    if (err instanceof AiUnavailable) return { ok: false, error: err.message || "Claude er ikke slått på." };
    if (err instanceof Anthropic.APIError) return { ok: false, error: "Fikk ikke kontakt med Claude. Prøv igjen om litt." };
    throw err;
  }
}

/** «Besøk» or «Spesiell uke», or back to an ordinary week. */
export async function markWeek(weekStart: string, kind: WeekKind | null) {
  const profile = await requireProfile();
  if (!DATE.test(weekStart) || (kind !== null && kind !== "besok" && kind !== "spesiell")) return;
  const supabase = await createClient();
  if (kind) must(await supabase.from("week_marks").upsert({ household_id: profile.household_id, week_start: weekStart, kind }, { onConflict: "household_id,week_start" }));
  else must(await supabase.from("week_marks").delete().eq("household_id", profile.household_id).eq("week_start", weekStart));
  refresh();
}

/** «Bestilt». Without a sum the app's own estimate is saved. */
export async function markOrdered(total: number | null): Promise<{ ok: true; id: string; left: number } | { ok: false; error: string }> {
  const ctx = await context();
  const sum = total !== null && Number.isFinite(total) && total >= 0 && total < 50_000 ? Math.round(total) : (await orderEstimate(ctx)).total;
  const res = await completeOrder(ctx, sum);
  if (!res) return { ok: false, error: "Fant ingenting å krysse av. Kanskje den andre alt har trykket «Bestilt»?" };
  await ctx.admin.from("activity_log").insert({ household_id: ctx.householdId, user_id: ctx.userId, source: "app", action: "ordered_groceries", entity: "grocery_order", entity_id: res.id, details: { total: sum, items: res.count } });
  refresh();
  return { ok: true, id: res.id, left: res.left };
}

export async function undoOrdered(orderId: string): Promise<{ ok: boolean }> {
  const ctx = await context();
  const ok = await undoOrder(ctx, orderId);
  refresh();
  return { ok };
}

/** Corrects the sum of an order afterwards. */
export async function setOrderTotal(orderId: string, total: number): Promise<{ ok: boolean }> {
  const ctx = await context();
  if (!Number.isFinite(total) || total < 0 || total >= 50_000) return { ok: false };
  const { error } = await ctx.admin.from("grocery_orders").update({ total_nok: Math.round(total) }).eq("id", orderId).eq("household_id", ctx.householdId).eq("status", "bestilt");
  refresh();
  return { ok: !error };
}

/** Fixed items on the list in a week without a menu. */
export async function addFixedNow(): Promise<number> {
  const ctx = await context();
  const added = await addFixedWithoutMenu(ctx.admin, ctx.householdId);
  refresh();
  return added;
}

/** «Fast vare» straight from a line on the list. */
export async function makeFixed(name: string, quantity: number | null, unit: string | null): Promise<{ ok: boolean }> {
  const ctx = await context();
  const clean = name.trim().slice(0, 80);
  if (!normalizeName(clean)) return { ok: false };
  const row = { fixed: true, quantity, unit, interval_days: 7, buy_where: "liste", store: null, muted: false, snoozed_until: null };
  const { data } = await ctx.admin.from("staples").select("id").eq("household_id", ctx.householdId).ilike("name", clean.replace(/[%_\\]/g, "\\$&")).maybeSingle();
  const { error } = data
    ? await ctx.admin.from("staples").update(row).eq("id", data.id)
    : await ctx.admin.from("staples").insert({ ...row, name: clean, household_id: ctx.householdId });
  revalidatePath("/handleliste/snart-tomt");
  return { ok: !error };
}
