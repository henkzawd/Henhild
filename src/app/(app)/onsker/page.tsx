import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { allRows } from "@/lib/supabase/all-rows";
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
  const [{ data }, obs] = await Promise.all([
    supabase
      .from("wishes")
      .select(WISH_COLUMNS)
      .neq("status", "archived")
      .order("priority")
      .order("created_at", { ascending: false }),
    allRows<{ wish_id: string; price: number; store: string | null; observed_at: string }>(
      (from, to) =>
        supabase
          .from("price_observations")
          .select("wish_id, price, store, observed_at, wish:wishes!inner(status)")
          .eq("wish.status", "active")
          .order("observed_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to),
      5000,
    ),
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
  // Read newest first, so it is the oldest that go if there are too many; the chart wants them in order.
  for (const o of obs.reverse()) (history[o.wish_id] ??= []).push({ at: o.observed_at, price: Number(o.price), store: o.store });

  return (
    <>
      <PageHeader title="Ønskeliste" />
      <WishList wishes={wishes} history={history} focusId={onske ?? null} claude={hasAnthropicKey()} />
    </>
  );
}
