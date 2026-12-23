"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, Plus, Store } from "lucide-react";
import { describeInterval, type RegularItem } from "@/lib/shopping/running-low";
import { useSafeTransition } from "@/components/safe-transition";
import { addRunningLowToList, markBought, snoozeRunningLow } from "./actions";

export type RunningLowItem = Pick<RegularItem, "key" | "name" | "buyWhere" | "store" | "intervalDays" | "daysSince">;

const since = (days: number) => (days === 0 ? "i dag" : days === 1 ? "i går" : `for ${days} dager siden`);

/**
 * "Snart tomt": regular buys that are probably running out. Things bought on the list get «Legg på»;
 * things bought in a shop of their own (bakery, coffee roaster) look different and get «Kjøpt» instead,
 * so they never end up in the Oda order.
 */
export function RunningLowList({
  items,
  onAdd,
  title = true,
}: {
  items: RunningLowItem[];
  /** The shopping list adds through its own live, offline-safe path. */
  onAdd?: (name: string) => void;
  title?: boolean;
}) {
  const [gone, setGone] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [, start] = useSafeTransition();
  const visible = items.filter((i) => !gone.includes(i.key));
  if (!visible.length) return null;

  const act = (item: RunningLowItem, fn: () => Promise<{ ok: boolean; error?: string }>) => {
    const showAgain = () => setGone((g) => g.filter((k) => k !== item.key));
    setGone((g) => [...g, item.key]);
    setError(null);
    start(async () => {
      const res = await fn();
      if (!res.ok) {
        showAgain();
        setError(res.error ?? "Noe gikk galt.");
      }
    }, showAgain);
  };
  const list = visible.filter((i) => i.buyWhere === "liste");
  const elsewhere = visible.filter((i) => i.buyWhere === "butikk");

  return (
    <section>
      {title && (
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg font-medium">Snart tomt</h2>
          <Link href="/handleliste/snart-tomt" className="text-sm text-muted-foreground underline">
            Endre
          </Link>
        </div>
      )}
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
        {list.map((i) => (
          <li key={i.key} className="flex items-center gap-3 px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{i.name}</span>
              <span className="block text-xs text-muted-foreground">
                Kjøpes {describeInterval(i.intervalDays)} · sist {since(i.daysSince)}
              </span>
            </span>
            <button
              type="button"
              onClick={() => act(i, () => snoozeRunningLow(i.name, i.intervalDays))}
              className="h-10 shrink-0 rounded-md px-2 text-sm text-muted-foreground active:bg-muted"
            >
              Ikke nå
            </button>
            <button
              type="button"
              onClick={() =>
                act(i, async () => {
                  if (onAdd) {
                    onAdd(i.name);
                    return { ok: true };
                  }
                  return addRunningLowToList(i.name);
                })
              }
              className="inline-flex h-10 items-center gap-1 rounded-md border border-border px-3 text-sm active:bg-muted"
            >
              <Plus className="size-4" /> Legg på
            </button>
          </li>
        ))}
        {elsewhere.map((i) => (
          <li key={i.key} className="flex items-center gap-3 bg-muted/40 px-4 py-3">
            <Store className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{i.name}</span>
              <span className="block text-xs text-muted-foreground">
                {i.store ? `Kjøpes hos ${i.store}` : "Kjøpes i egen butikk"} · sist {since(i.daysSince)}
              </span>
            </span>
            <button
              type="button"
              onClick={() => act(i, () => snoozeRunningLow(i.name, i.intervalDays))}
              className="h-10 shrink-0 rounded-md px-2 text-sm text-muted-foreground active:bg-muted"
            >
              Ikke nå
            </button>
            <button
              type="button"
              onClick={() => act(i, () => markBought(i.name))}
              className="inline-flex h-10 items-center gap-1 rounded-md border border-border px-3 text-sm active:bg-muted"
            >
              <Check className="size-4" /> Kjøpt
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
    </section>
  );
}
