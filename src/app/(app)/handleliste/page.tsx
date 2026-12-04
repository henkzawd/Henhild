import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { mainListId, purchaseSuggestions } from "@/lib/shopping/server";
import { hasAnthropicKey } from "@/lib/ai/config";
import { todayInOslo } from "@/lib/dates";
import { loadRunningLow } from "@/lib/shopping/running-low-server";
import { ShoppingList, type Item, type ListInfo } from "./shopping-list";

export const metadata: Metadata = { title: "Handleliste" };
export const maxDuration = 120;

const ITEM_COLUMNS =
  "id, list_id, name, quantity, unit, category, note, optional, alternatives, source, checked, checked_at, created_at";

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
    supabase.from("shopping_items").select(ITEM_COLUMNS).eq("list_id", active.id).order("created_at"),
    purchaseSuggestions(supabase),
    isMainList ? loadRunningLow(supabase, profile.household_id, todayInOslo()) : Promise.resolve([]),
  ]);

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
      templates={templates ?? []}
      ai={hasAnthropicKey()}
      fastOrders={(fastOrders ?? []).map((o) => o.name as string)}
    />
  );
}
