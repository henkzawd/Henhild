"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { WeekMark } from "@/components/week-mark";
import type { Saving } from "@/lib/ai/groceries";
import { kroner, lineCost, listCost, priceBook, roundTen, toBase, unpriced, type ItemPrice } from "@/lib/shopping/prices";
import { normalizeName } from "@/lib/shopping/running-low";
import { cn } from "@/lib/utils";
import { useSafeTransition } from "@/components/safe-transition";
import { fillMissingPrices, findSavings } from "./week-actions";
import type { Item } from "./shopping-list";

export type WeekInfo = {
  /** Monday of the week the list is for. */
  weekStart: string;
  goal: number;
  kind: "besok" | "spesiell" | null;
  /** Already ordered for this week, in kroner. */
  ordered: number;
  prices: ItemPrice[];
  /** Names bought in a shop of their own; not part of the sum. */
  elsewhere: string[];
};

const keyOf = (i: Pick<Item, "name" | "quantity" | "unit">) => `${normalizeName(i.name)}|${toBase(i.quantity, i.unit).base}`;

/** The week's sum, worked out on the phone. New lines get a price by themselves a few seconds after they are added. */
export function useWeekSum(week: WeekInfo, open: Item[], canAsk: boolean) {
  const [fetched, setFetched] = useState<ItemPrice[]>([]);
  const [busy, setBusy] = useState(false);
  const asked = useRef(new Set<string>());

  const book = useMemo(() => {
    const newest = new Map<string, ItemPrice>();
    for (const p of [...week.prices, ...fetched]) {
      const key = `${p.item_key}|${p.unit_base}`;
      const have = newest.get(key);
      if (!have || p.updated_at >= have.updated_at) newest.set(key, p);
    }
    return priceBook([...newest.values()]);
  }, [week.prices, fetched]);

  const lines = useMemo(() => {
    const elsewhere = new Set(week.elsewhere);
    return open.filter((i) => !elsewhere.has(normalizeName(i.name)));
  }, [open, week.elsewhere]);

  // Each thing is asked about once, and never while they are still typing the list.
  const missing = useMemo(() => unpriced(lines, book), [lines, book]);
  const wanted = missing.map(keyOf).sort().join(";");
  useEffect(() => {
    if (!canAsk || busy || !wanted) return;
    const todo = missing.filter((l) => !asked.current.has(keyOf(l)));
    if (!todo.length) return;
    const timer = setTimeout(() => {
      todo.forEach((l) => asked.current.add(keyOf(l)));
      setBusy(true);
      fillMissingPrices(todo.map(({ name, quantity, unit }) => ({ name, quantity, unit })))
        .then(setFetched, () => {})
        .finally(() => setBusy(false));
    }, 3000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, canAsk, busy]);

  return { ...listCost(lines, book), busy, lines, book };
}

export function WeekSum({
  week,
  sum,
  listId,
  ai,
  onDrop,
  onSwap,
}: {
  week: WeekInfo;
  sum: ReturnType<typeof useWeekSum>;
  listId: string;
  ai: boolean;
  onDrop: (id: string) => void;
  onSwap: (id: string, to: string) => void;
}) {
  const total = sum.total + week.ordered;
  const over = roundTen(total - week.goal);
  const isOver = over > 0;
  // A week with guests may cost more: same facts, no colour.
  const loud = isOver && !week.kind;
  const share = Math.min(100, (total / Math.max(1, week.goal)) * 100);
  const facts = [
    week.ordered > 0 ? `${kroner(week.ordered)} er bestilt` : null,
    isOver ? `${kroner(over)} over målet` : null,
    sum.busy ? "Finner priser …" : sum.missing > 0 ? `${sum.missing} ${sum.missing === 1 ? "vare" : "varer"} uten pris` : null,
  ].filter(Boolean);

  return (
    <section aria-label="Ukesum" className="mx-5 mb-3 rounded-lg border border-border bg-surface p-4">
      <p className="tabular-nums">
        <span className="text-sm text-muted-foreground">ca. </span>
        <span className={cn("text-xl font-medium", loud && "text-danger")}>{roundTen(total).toLocaleString("nb-NO")}</span>
        <span className="text-sm text-muted-foreground"> av {kroner(week.goal)}</span>
      </p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full transition-[width]", loud ? "bg-danger" : isOver ? "bg-muted-foreground" : "bg-success")} style={{ width: `${share}%` }} />
      </div>
      {facts.length > 0 && <p className={cn("mt-2 text-sm", loud ? "text-danger" : "text-muted-foreground")}>{facts.join(" · ")}</p>}
      <div className="mt-3 flex items-center justify-between gap-2">
        <WeekMark weekStart={week.weekStart} kind={week.kind} />
        <Link href="/handleliste/snart-tomt" className="text-sm text-muted-foreground underline">
          Faste varer
        </Link>
      </div>
      {ai && sum.lines.length > 2 && <Savings listId={listId} items={sum.lines} onDrop={onDrop} onSwap={onSwap} />}
      {sum.lines.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer py-1 text-muted-foreground">Pris per vare</summary>
          <ul className="mt-1 space-y-1">
            {[...sum.lines]
              .map((l) => ({ l, cost: lineCost(l, sum.book) }))
              .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1))
              .map(({ l, cost }) => {
                const guess = !(sum.book.get(normalizeName(l.name)) ?? []).some((p) => p.source === "oda");
                return (
                  <li key={l.id} className="flex justify-between gap-3">
                    <span>{l.name}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">{cost === null ? "uten pris" : `${kroner(cost)}${guess ? " *" : ""}`}</span>
                  </li>
                );
              })}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            * anslag. Når Claude fyller handlekurven på Oda, lagres de riktige prisene. Ukesmålet endres i{" "}
            <Link href="/innstillinger" className="underline">
              innstillingene
            </Link>
            .
          </p>
        </details>
      )}
    </section>
  );
}

function Savings({ listId, items, onDrop, onSwap }: { listId: string; items: Item[]; onDrop: (id: string) => void; onSwap: (id: string, to: string) => void }) {
  const [savings, setSavings] = useState<Saving[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();
  const shown = savings?.filter((s) => items.some((i) => i.id === s.itemId));

  return (
    <div className="mt-2 text-sm">
      <button
        type="button"
        disabled={busy}
        className="py-1 underline disabled:opacity-60"
        onClick={() =>
          start(async () => {
            setError(null);
            const res = await findSavings(listId);
            if (res.ok) setSavings(res.savings);
            else setError(res.error);
          })
        }
      >
        {busy ? "Claude ser over lista …" : "Se hva vi kan spare"}
      </button>
      {error && <p className="text-danger">{error}</p>}
      {savings?.length === 0 && <p className="text-muted-foreground">Fant ingenting som monner. Lista er allerede rimelig.</p>}
      {shown && shown.length > 0 && (
        <ul className="mt-1 divide-y divide-border">
          {shown.map((s) => (
            <li key={s.itemId} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block">{s.replaceWith ? `Bytt ${s.name.toLowerCase()} med ${s.replaceWith.toLowerCase()}` : `Dropp ${s.name.toLowerCase()}`}</span>
                <span className="block text-xs text-muted-foreground">
                  sparer ca. {kroner(s.saves)} · {s.why}
                </span>
              </span>
              <button
                type="button"
                className="shrink-0 rounded-full border border-border px-3 py-1.5"
                onClick={() => (s.replaceWith ? onSwap(s.itemId, s.replaceWith) : onDrop(s.itemId))}
              >
                {s.replaceWith ? "Bytt" : "Dropp"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
