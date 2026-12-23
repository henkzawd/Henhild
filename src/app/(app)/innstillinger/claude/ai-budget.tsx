"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSafeTransition } from "@/components/safe-transition";
import { setAiBudget } from "./actions";

const kr = (n: number) => `${n.toLocaleString("nb-NO", { maximumFractionDigits: n < 10 ? 2 : 0 })} kr`;

export function AiBudget({ spent, budget, hasKey }: { spent: number; budget: number; hasKey: boolean }) {
  const [value, setValue] = useState(String(budget));
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();
  const share = budget > 0 ? Math.min(1, spent / budget) : 1;

  return (
    <section className="rounded-lg border border-border bg-surface p-4">
      <p className="font-medium">Claude i appen</p>
      {hasKey ? (
        <p className="mt-1 text-muted-foreground">
          Brukes til «Lag forslag med Claude», priser på handlelisten, bankfiler og prissjekk på ønskelisten. Appen stopper når månedens grense er nådd.
        </p>
      ) : (
        <p className="mt-1 text-muted-foreground">Ikke slått på ennå. Appen finner ingen Anthropic-nøkkel (ANTHROPIC_API_KEY i Vercel).</p>
      )}
      <div className="mt-4">
        <div className="flex justify-between text-sm">
          <span>Brukt denne måneden</span>
          <span className="tabular-nums">
            {kr(spent)} av {kr(budget)}
          </span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary" style={{ width: `${share * 100}%` }} />
        </div>
      </div>
      <form
        className="mt-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const res = await setAiBudget(Number(value));
            setMessage(res.ok ? "Lagret." : res.error);
          });
        }}
      >
        <label className="sr-only" htmlFor="budget">
          Månedsgrense i kroner
        </label>
        <Input id="budget" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} />
        <Button disabled={busy} variant="outline">
          Lagre grense
        </Button>
      </form>
      {message && <p className="mt-2 text-sm text-muted-foreground">{message}</p>}
      <p className="mt-3 text-xs text-muted-foreground">
        Beløpet er appens eget anslag. Anthropics regning er fasit, så sett også en grense der.
      </p>
    </section>
  );
}
