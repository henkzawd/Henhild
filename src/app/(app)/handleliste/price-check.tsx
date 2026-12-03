"use client";

import { useState, useTransition } from "react";
import { Coins } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkListPrices } from "../grocery-ai-actions";
import type { PriceCheck } from "@/lib/ai/groceries";

const kr = (n: number) => `${Math.round(n).toLocaleString("nb-NO")} kr`;

/** "Hva koster handlelisten?" – an estimate from our own receipts, with a few ways to save. */
export function PriceCheckPanel({ listId }: { listId: string }) {
  const [result, setResult] = useState<PriceCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const run = () =>
    start(async () => {
      setError(null);
      const res = await checkListPrices(listId);
      if (res.ok) setResult(res.data);
      else setError(res.error);
    });

  return (
    <section className="mx-5 mt-6 rounded-lg border border-border bg-surface p-4 text-sm">
      {!result ? (
        <Button variant="outline" size="sm" className="w-full" onClick={run} disabled={busy}>
          <Coins /> {busy ? "Claude regner (ca. et halvt minutt) …" : "Prissjekk handlelisten"}
        </Button>
      ) : (
        <div className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <p className="font-medium">Omtrent {kr(result.totalt)}</p>
            <button type="button" className="text-xs text-muted-foreground underline" onClick={run} disabled={busy}>
              {busy ? "Sjekker …" : "Sjekk på nytt"}
            </button>
          </div>
          {result.billigste_butikk && <p className="text-muted-foreground">Billigst for dere så langt: {result.billigste_butikk}</p>}
          {result.tips.length > 0 && (
            <ul className="list-disc space-y-1 pl-5">
              {result.tips.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
          <details>
            <summary className="cursor-pointer text-muted-foreground">Pris per vare</summary>
            <ul className="mt-2 space-y-1">
              {result.varer.map((v) => (
                <li key={v.vare} className="flex justify-between gap-3">
                  <span>{v.vare}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {kr(v.pris)}
                    {v.kilde === "anslag" && " *"}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted-foreground">* anslag. Resten bygger på kvitteringene deres.</p>
          </details>
        </div>
      )}
      {error && <p className="mt-2 text-danger">{error}</p>}
    </section>
  );
}
