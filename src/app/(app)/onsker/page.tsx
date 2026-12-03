import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { hasAnthropicKey } from "@/lib/ai/config";
import { WISH_COLUMNS, type Wish } from "@/lib/wishes/check";
import { WishList } from "./wish-list";
import type { PricePoint } from "./price-chart";

export const metadata: Metadata = { title: "Ønskeliste" };
export const maxDuration = 300;

export default async function WishesPage({ searchParams }: { searchParams: Promise<{ onske?: string }> }) {
  await requireProfile();
  const { onske } = await searchParams;
  const supabase = await createClient();
  const [{ data }, { data: obs }] = await Promise.all([
    supabase
      .from("wishes")
      .select(WISH_COLUMNS)
      .neq("status", "archived")
      .order("priority")
      .order("created_at", { ascending: false }),
    supabase.from("price_observations").select("wish_id, price, store, observed_at").order("observed_at").limit(5000),
  ]);
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const wishes = ((data ?? []) as Wish[]).map((w) => ({
    ...w,
    target_price: num(w.target_price),
    last_price: num(w.last_price),
    lowest_price: num(w.lowest_price),
    usual_price: num(w.usual_price),
    lowest_90d: num(w.lowest_90d),
  }));
  const history: Record<string, PricePoint[]> = {};
  for (const o of obs ?? []) {
    (history[o.wish_id as string] ??= []).push({ at: o.observed_at as string, price: Number(o.price), store: o.store as string | null });
  }

  return (
    <>
      <PageHeader title="Ønskeliste" />
      <WishList wishes={wishes} history={history} focusId={onske ?? null} claude={hasAnthropicKey()} />
    </>
  );
}
