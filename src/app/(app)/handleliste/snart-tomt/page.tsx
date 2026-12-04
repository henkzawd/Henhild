import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { todayInOslo } from "@/lib/dates";
import { loadRegularItems } from "@/lib/shopping/running-low-server";
import { RunningLowList } from "./running-low-list";
import { NewStaple, StapleRow } from "./staples-client";

export const metadata: Metadata = { title: "Snart tomt" };

export default async function RunningLowPage() {
  const profile = await requireProfile();
  const supabase = await createClient();
  const items = await loadRegularItems(supabase, profile.household_id, todayInOslo());
  const due = items.filter((i) => i.due);
  const rest = [...items].sort((a, b) => a.name.localeCompare(b.name, "nb"));

  return (
    <div className="px-5 pb-10">
      <header className="pb-4 pt-[calc(env(safe-area-inset-top)+1rem)]">
        <Link href="/handleliste" className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ChevronLeft className="size-4" /> Handleliste
        </Link>
        <h1 className="mt-2 text-3xl font-medium">Snart tomt</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Appen lærer hvor ofte dere kjøper ting, fra det dere huker av på handlelisten og fra butikkene i bankfilene. Når det nærmer
          seg tiden, dukker varen opp her, på handlelisten og på «I dag». Middagsvarer fra ukesmenyen telles ikke med.
        </p>
      </header>

      {due.length > 0 && (
        <div className="mb-6">
          <RunningLowList items={due} title={false} />
        </div>
      )}

      <h2 className="mb-2 text-lg font-medium">Det dere kjøper jevnlig</h2>
      {rest.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          {rest.map((i) => (
            <StapleRow
              key={i.key}
              item={{
                name: i.name,
                buyWhere: i.buyWhere,
                store: i.store,
                intervalDays: i.intervalDays,
                ownInterval: i.ownInterval,
                muted: i.muted,
                times: i.times,
                lastBought: i.lastBought,
              }}
            />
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
