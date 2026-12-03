import type { Metadata } from "next";
import Link from "next/link";
import { History } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { Stars } from "@/components/stars";
import { createClient } from "@/lib/supabase/server";
import { formatDay } from "@/lib/dates";

export const metadata: Metadata = { title: "Historikk" };

type MealRow = {
  id: string;
  cooked_on: string;
  rating: number | null;
  comment: string | null;
  recipe: { id: string; title: string } | null;
  cook: { display_name: string } | null;
};

export default async function HistoryPage() {
  const supabase = await createClient();
  const { data } = await supabase
    .from("meals")
    .select("id, cooked_on, rating, comment, recipe:recipes(id, title), cook:profiles(display_name)")
    .order("cooked_on", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(100);
  const meals = (data ?? []) as unknown as MealRow[];

  if (meals.length === 0) {
    return (
      <EmptyState icon={<History />} title="Ingen middager logget ennå">
        Trykk «Vi lagde den» på en oppskrift etter middag. Da bygger dere opp en historikk med
        vurderinger.
      </EmptyState>
    );
  }

  return (
    <ul className="mx-5 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
      {meals.map((m) => (
        <li key={m.id}>
          <Link href={m.recipe ? `/mat/oppskrifter/${m.recipe.id}` : "#"} className="block px-4 py-3 active:bg-muted">
            <div className="flex items-baseline justify-between gap-3">
              <p className="font-medium">{m.recipe?.title ?? "Slettet oppskrift"}</p>
              <Stars value={m.rating} />
            </div>
            <p className="text-sm text-muted-foreground">
              {formatDay(m.cooked_on)}
              {m.cook && ` · ${m.cook.display_name}`}
            </p>
            {m.comment && <p className="mt-1 text-sm">«{m.comment}»</p>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
