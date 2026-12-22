import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { dueFixedStaples, mainListId, purchaseSuggestions } from "@/lib/shopping/server";
import { foodSettings, loadPrices, shopWeek, weekKind } from "@/lib/shopping/prices-server";
import { boughtElsewhere, orderedForWeek, pendingCart, recentOrder } from "@/lib/shopping/order";
import { normalizeName } from "@/lib/shopping/running-low";
import { hasAnthropicKey } from "@/lib/ai/config";
import { todayInOslo } from "@/lib/dates";
import { loadRunningLow } from "@/lib/shopping/running-low-server";
import { ShoppingList, type Item, type ListInfo } from "./shopping-list";

export const metadata: Metadata = { title: "Handleliste" };
export const maxDuration = 120;

const ITEM_COLUMNS =
  "id, list_id, name, quantity, unit, category, note, optional, alternatives, source, checked, checked_at, created_at, order_id, fixed";

export default async function Page({ searchParams }: { searchParams: Promise<{ liste?: string }> }) {
  const profile = await requireProfile();
  const { liste } = await searchParams;
  const supabase = await createClient();

  await mainListId(supabase); // makes sure there is at least one list
  const [{ data: lists }, { data: categories }, { data: templates }] = await Promise.all([
    supabase.from("shopping_lists").select("id, name").eq("archived", false).order("position").order("created_at"),
    supabase.from("categories").select("slug, name, store_order").order("store_order"),
    supabase.from("shopping_templates").select("id, name").order("name"),
  ]);
  const { data: fastOrders } = await supabase.from("quick_orders").select("name").order("name");
  const allLists = (lists ?? []) as ListInfo[];
  const active = allLists.find((l) => l.id === liste) ?? allLists[0];

  const isMainList = active.id === allLists[0].id;
  const [{ data: items }, { suggestions, again }, runningLow] = await Promise.all([
    supabase.from("shopping_items").select(ITEM_COLUMNS).eq("list_id", active.id).is("order_id", null).order("created_at"),
    purchaseSuggestions(supabase),
    isMainList ? loadRunningLow(supabase, profile.household_id, todayInOslo()) : Promise.resolve([]),
  ]);

  const household = profile.household_id;
  const weekStart = await shopWeek(supabase, household, todayInOslo());
  const [food, kind, prices, elsewhere, cart, last, { data: plan }, fixed, ordered] = await Promise.all([
    foodSettings(supabase, household),
    weekKind(supabase, household, weekStart),
    isMainList ? loadPrices(supabase, household) : [],
    boughtElsewhere(supabase, household),
    pendingCart(supabase, household),
    recentOrder(supabase, household),
    supabase.from("meal_plans").select("status").eq("household_id", household).eq("week_start", weekStart).maybeSingle(),
    isMainList ? dueFixedStaples(supabase, household) : [],
    orderedForWeek(supabase, household, weekStart),
  ]);
  const have = new Set((items ?? []).map((i) => normalizeName(i.name as string)));
  const settled = plan?.status === "approved" || plan?.status === "shopped" || !!last;

  return (
    <ShoppingList
      key={active.id}
      lists={allLists}
      activeList={active}
      isMainList={isMainList}
      initialItems={(items ?? []) as Item[]}
      categories={categories ?? []}
      suggestions={suggestions}
      again={again}
      runningLow={runningLow.map(({ key, name, buyWhere, store, intervalDays, daysSince }) => ({ key, name, buyWhere, store, intervalDays, daysSince }))}
      week={{ weekStart, goal: food.weekGoal, kind, ordered, prices, elsewhere: [...elsewhere] }}
      order={{ cart: cart && { total: cart.total, notFound: cart.not_found }, last: last && { id: last.id, total: last.total } }}
      menuReady={plan?.status === "approved"}
      fixedWaiting={settled ? 0 : fixed.filter((f) => !have.has(normalizeName(f.name))).length}
      templates={templates ?? []}
      ai={hasAnthropicKey()}
      fastOrders={(fastOrders ?? []).map((o) => o.name as string)}
    />
  );
}
