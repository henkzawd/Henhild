import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { QUICK_ORDER_COLUMNS, type QuickOrder } from "@/lib/shopping/quick-orders";
import { OrderCard, OrderForm } from "./orders-client";

export const metadata: Metadata = { title: "Faste bestillinger" };

export default async function QuickOrdersPage() {
  await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("quick_orders").select(QUICK_ORDER_COLUMNS).order("name");
  const orders = (data ?? []) as QuickOrder[];

  return (
    <div className="px-5 pb-10">
      <header className="pb-4 pt-[calc(env(safe-area-inset-top)+1rem)]">
        <Link href="/handleliste" className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ChevronLeft className="size-4" /> Handleliste
        </Link>
        <h1 className="mt-2 text-3xl font-medium">Faste bestillinger</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Ting som ikke er middag, men som dere lager ofte: smoothie, bananpannekaker, matpakke. Trykk «Legg på listen», eller skriv
          bare «smoothie til 2» i feltet på «I dag». Claude husker nye ting dere bestiller der.
        </p>
      </header>
      <ul className="space-y-3">
        {orders.map((o) => (
          <OrderCard key={o.id} order={{ ...o, servings: Number(o.servings) }} />
        ))}
      </ul>
      {!orders.length && <p className="text-sm text-muted-foreground">Ingen ennå.</p>}
      <details className="mt-6 rounded-lg border border-border bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-medium">Ny fast bestilling</summary>
        <OrderForm order={null} />
      </details>
    </div>
  );
}
