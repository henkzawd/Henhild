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
  "id, list_id, name, quantity, unit, category, note, optional, alternatives, source, checked, checked_at, created_at, order_id, fixed, updated_at";

export default async function Page({ searchParams }: { searchParams: Promise<{ liste?: string }> }) {
  const profile = await requireProfile();
  const { liste } = await searchParams;
  const loadedAt = new Date().getTime();
  const supabase = await createClient();

  const household = profile.household_id;
  const today = todayInOslo();

  const readLists = async () => {
    const { data } = await supabase.from("shopping_lists").select("id, name").eq("archived", false).order("position").order("created_at");
    return (data ?? []) as ListInfo[];
  };
  const found = readLists().then(async (all) => {
    if (!all.length && (await mainListId(supabase))) all = await readLists(); // the very first visit
    const active = all.find((l) => l.id === liste) ?? all[0];
    if (!active) throw new Error("Fant ingen handleliste");
    return { all, active, isMain: active.id === all[0].id };
  });
  // Everything starts at once; a few things wait only for the one answer they need.
  const onMain = async <T,>(load: () => PromiseLike<T>, otherwise: T) => (liste && !(await found).isMain ? otherwise : load());
  const week = shopWeek(supabase, household, today);

  const [
    { all: allLists, active, isMain: isMainList },
    { data: items },
    { data: categories },
    { data: templates },
    { data: fastOrders },
    { suggestions, again },
    runningLow,
    weekStart,
    food,
    kind,
    prices,
    elsewhere,
    cart,
    last,
    { data: plan },
    fixed,
    ordered,
  ] = await Promise.all([
    found,
    found.then(({ active }) => supabase.from("shopping_items").select(ITEM_COLUMNS).eq("list_id", active.id).is("order_id", null).order("created_at")),
    supabase.from("categories").select("slug, name, store_order").order("store_order"),
    supabase.from("shopping_templates").select("id, name").order("name"),
    supabase.from("quick_orders").select("name").order("name"),
    purchaseSuggestions(supabase),
    onMain(() => loadRunningLow(supabase, household, today), []),
    week,
    foodSettings(supabase, household),
    week.then((w) => weekKind(supabase, household, w)),
    onMain(() => loadPrices(supabase, household), []),
    boughtElsewhere(supabase, household),
    pendingCart(supabase, household),
    recentOrder(supabase, household),
    week.then((w) => supabase.from("meal_plans").select("status").eq("household_id", household).eq("week_start", w).maybeSingle()),
    onMain(() => dueFixedStaples(supabase, household), []),
    week.then((w) => orderedForWeek(supabase, household, w)),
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
      loadedAt={loadedAt}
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
