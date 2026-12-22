import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { todayInOslo } from "@/lib/dates";
import { loadRegularItems } from "@/lib/shopping/running-low-server";
import { RunningLowList } from "./running-low-list";
import type { RegularItem } from "@/lib/shopping/running-low";
import { AddFixed, NewStaple, StapleRow } from "./staples-client";

export const metadata: Metadata = { title: "Faste varer" };

const toRow = ({ name, buyWhere, store, intervalDays, ownInterval, muted, lastBought, fixed, quantity, unit }: RegularItem) => ({
  name,
  buyWhere,
  store,
  intervalDays,
  ownInterval,
  muted,
  lastBought,
  fixed,
  quantity,
  unit,
});

export default async function RunningLowPage() {
  const profile = await requireProfile();
  const supabase = await createClient();
  const items = await loadRegularItems(supabase, profile.household_id, todayInOslo());
  const due = items.filter((i) => i.due);
  const byName = [...items].sort((a, b) => a.name.localeCompare(b.name, "nb"));
  const fixed = byName.filter((i) => i.fixed);
  const rest = byName.filter((i) => !i.fixed);
  // Bought about every week, without being a fixed item yet.
  const ideas = rest.filter((i) => i.buyWhere === "liste" && !i.muted && i.intervalDays <= 10).sort((a, b) => b.times - a.times).slice(0, 8);

  return (
    <div className="px-5 pb-10">
      <header className="pb-4 pt-[calc(env(safe-area-inset-top)+1rem)]">
        <Link href="/handleliste" className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ChevronLeft className="size-4" /> Handleliste
        </Link>
        <h1 className="mt-2 text-3xl font-medium">Faste varer og snart tomt</h1>
      </header>

      <section className="mb-8">
        <h2 className="text-lg font-medium">Faste varer</h2>
        <p className="mb-3 mt-1 text-sm text-muted-foreground">Kommer på handlelisten av seg selv når ukesmenyen godkjennes.</p>
        {fixed.length > 0 && (
          <ul className="mb-3 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {fixed.map((i) => (
              <StapleRow key={i.key} item={toRow(i)} />
            ))}
          </ul>
        )}
        <AddFixed ideas={ideas.map((i) => i.name)} first={fixed.length === 0} />
      </section>

      {due.length > 0 && (
        <div className="mb-6">
          <RunningLowList items={due} title={false} />
        </div>
      )}

      <h2 className="text-lg font-medium">Det dere ellers kjøper jevnlig</h2>
      <p className="mb-3 mt-1 text-sm text-muted-foreground">
        Appen lærer hvor ofte dere kjøper ting, fra det dere huker av eller bestiller og fra butikkene i bankfilene. Når det nærmer seg
        tiden, dukker varen opp her, på handlelisten og på «I dag». Middagsvarer fra ukesmenyen telles ikke med.
      </p>
      {rest.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          {rest.map((i) => (
            <StapleRow key={i.key} item={toRow(i)} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          Ingenting ennå. Når dere har kjøpt det samme tre ganger via handlelisten, dukker det opp her. Dere kan også legge til noe
          selv under.
        </p>
      )}

      <details className="mt-6 rounded-lg border border-border bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-medium">Legg til noe dere kjøper jevnlig</summary>
        <NewStaple />
      </details>
    </div>
  );
}
