import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { hasAnthropicKey } from "@/lib/ai/config";
import { formatDay } from "@/lib/dates";
import { ReceiptScanner } from "./receipt-scanner";
import { DeleteReceipt } from "./delete-receipt";

export const metadata: Metadata = { title: "Kvitteringer" };
export const maxDuration = 120;

const kr = (n: number) => `${n.toLocaleString("nb-NO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kr`;

export default async function ReceiptsPage({ searchParams }: { searchParams: Promise<{ vare?: string }> }) {
  await requireProfile();
  const { vare } = await searchParams;
  const supabase = await createClient();
  const { data } = await supabase
    .from("receipts")
    .select("id, store, purchased_on, total_nok, created_at, items:receipt_items(id, name, quantity, unit, price_nok, discounted)")
    .order("purchased_on", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(30);
  type Row = {
    id: string;
    store: string | null;
    purchased_on: string | null;
    total_nok: number | null;
    items: { id: string; name: string; quantity: number | null; unit: string | null; price_nok: number; discounted: boolean }[];
  };
  const receipts = (data ?? []) as Row[];
  const q = vare?.trim().toLowerCase();

  return (
    <div className="px-5 pb-10">
      <header className="pb-4 pt-[calc(env(safe-area-inset-top)+1rem)]">
        <Link href="/handleliste" className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ChevronLeft className="size-4" /> Handleliste
        </Link>
        <h1 className="mt-2 text-3xl font-medium">Kvitteringer</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Ta bilde av kvitteringen etter handelen. Appen lærer hva varene faktisk koster, og bruker det når handlelisten prissjekkes.
          Selve bildet lagres ikke.
        </p>
      </header>

      {hasAnthropicKey() ? (
        <ReceiptScanner />
      ) : (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">Krever at Claude er slått på i appen.</p>
      )}

      <form className="mt-6" action="/handleliste/kvitteringer">
        <input
          name="vare"
          defaultValue={vare ?? ""}
          placeholder="Søk etter vare, f.eks. melk"
          className="h-11 w-full rounded-md border border-border bg-surface px-4"
        />
      </form>

      {q ? (
        <ul className="mt-3 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface text-sm">
          {receipts
            .flatMap((r) => r.items.filter((i) => i.name.toLowerCase().includes(q)).map((i) => ({ ...i, r })))
            .map((i) => (
              <li key={i.id} className="flex justify-between gap-3 px-4 py-3">
                <span>
                  {i.name}
                  <span className="block text-xs text-muted-foreground">
                    {[i.r.store, i.r.purchased_on && formatDay(i.r.purchased_on, { day: "numeric", month: "short" }), i.discounted && "tilbud"]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="tabular-nums">{kr(Number(i.price_nok))}</span>
              </li>
            ))}
        </ul>
      ) : (
        <ul className="mt-3 space-y-3">
          {receipts.map((r) => (
            <li key={r.id} className="rounded-lg border border-border bg-surface">
              <details>
                <summary className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3">
                  <span>
                    <span className="block font-medium">{r.store ?? "Ukjent butikk"}</span>
                    <span className="block text-xs text-muted-foreground">
                      {r.purchased_on ? formatDay(r.purchased_on, { weekday: "short", day: "numeric", month: "short" }) : ""} · {r.items.length} varer
                    </span>
                  </span>
                  {r.total_nok !== null && <span className="tabular-nums">{kr(Number(r.total_nok))}</span>}
                </summary>
                <ul className="divide-y divide-border border-t border-border text-sm">
                  {r.items.map((i) => (
                    <li key={i.id} className="flex justify-between gap-3 px-4 py-2">
                      <span>
                        {i.name}
                        {i.discounted && <span className="ml-2 text-xs text-success">tilbud</span>}
                      </span>
                      <span className="tabular-nums">{kr(Number(i.price_nok))}</span>
                    </li>
                  ))}
                </ul>
                <DeleteReceipt id={r.id} />
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
