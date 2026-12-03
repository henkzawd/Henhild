import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { mainListId, purchaseSuggestions } from "@/lib/shopping/server";
import { hasAnthropicKey } from "@/lib/ai/config";
import { ShoppingList, type Item, type ListInfo } from "./shopping-list";

export const metadata: Metadata = { title: "Handleliste" };
export const maxDuration = 120;

const ITEM_COLUMNS =
  "id, list_id, name, quantity, unit, category, note, optional, alternatives, source, checked, checked_at, created_at";

export default async function Page({ searchParams }: { searchParams: Promise<{ liste?: string }> }) {
  await requireProfile();
  const { liste } = await searchParams;
  const supabase = await createClient();

  await mainListId(supabase); // makes sure there is at least one list
  const [{ data: lists }, { data: categories }, { data: templates }] = await Promise.all([
    supabase.from("shopping_lists").select("id, name").eq("archived", false).order("position").order("created_at"),
    supabase.from("categories").select("slug, name, store_order").order("store_order"),
    supabase.from("shopping_templates").select("id, name").order("name"),
  ]);
  const allLists = (lists ?? []) as ListInfo[];
  const active = allLists.find((l) => l.id === liste) ?? allLists[0];

  const [{ data: items }, { suggestions, again }] = await Promise.all([
    supabase.from("shopping_items").select(ITEM_COLUMNS).eq("list_id", active.id).order("created_at"),
    purchaseSuggestions(supabase),
  ]);

  return (
    <ShoppingList
      key={active.id}
      lists={allLists}
      activeList={active}
      isMainList={active.id === allLists[0].id}
      initialItems={(items ?? []) as Item[]}
      categories={categories ?? []}
      suggestions={suggestions}
      again={again}
      templates={templates ?? []}
      ai={hasAnthropicKey()}
    />
  );
}
