import type { Metadata } from "next";
import Link from "next/link";
import { ChefHat, Clock, Flag, Plus } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { Stars } from "@/components/stars";
import { listRecipes, type RecipeListItem } from "@/lib/recipes/queries";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Oppskrifter" };

const SORTS = {
  navn: { label: "A–Å" },
  rating: { label: "Best likt" },
  oftest: { label: "Oftest" },
  lenge: { label: "Lenge siden" },
} as const;
type SortKey = keyof typeof SORTS;

function sortRecipes(list: RecipeListItem[], sort: SortKey) {
  const copy = [...list];
  if (sort === "rating") copy.sort((a, b) => (b.stats?.avg_rating ?? 0) - (a.stats?.avg_rating ?? 0));
  if (sort === "oftest") copy.sort((a, b) => (b.stats?.times_cooked ?? 0) - (a.stats?.times_cooked ?? 0));
  if (sort === "lenge")
    copy.sort((a, b) => (a.stats?.last_cooked_on ?? "0000").localeCompare(b.stats?.last_cooked_on ?? "0000"));
  return copy;
}

export default async function RecipesPage({ searchParams }: PageProps<"/mat/oppskrifter">) {
  const { sort: rawSort } = await searchParams;
  const sort: SortKey = typeof rawSort === "string" && rawSort in SORTS ? (rawSort as SortKey) : "navn";
  const recipes = sortRecipes(await listRecipes(), sort);

  return (
    <div className="px-5">
      <div className="mb-4 flex gap-2 overflow-x-auto">
        {(Object.keys(SORTS) as SortKey[]).map((key) => (
          <Link
            key={key}
            href={key === "navn" ? "/mat/oppskrifter" : `/mat/oppskrifter?sort=${key}`}
            className={cn(
              "shrink-0 rounded-full border px-4 py-2 text-sm",
              sort === key ? "border-foreground bg-surface font-medium" : "border-border text-muted-foreground",
            )}
          >
            {SORTS[key].label}
          </Link>
        ))}
      </div>

      {recipes.length === 0 ? (
        <EmptyState icon={<ChefHat />} title="Ingen oppskrifter ennå">
          Lim inn en lenke til en oppskrift du liker, eller skriv inn en selv.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          {recipes.map((r) => (
            <li key={r.id}>
              <Link href={`/mat/oppskrifter/${r.id}`} className="flex min-h-16 items-center gap-3 px-4 py-3 active:bg-muted">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{r.title}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
                    {r.total_minutes && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3.5" />
                        {r.total_minutes} min
                      </span>
                    )}
                    <Stars value={r.stats?.avg_rating ?? null} />
                    {(r.stats?.times_cooked ?? 0) > 0 && <span>Laget {r.stats!.times_cooked}×</span>}
                  </p>
                </div>
                {r.priority === "next_week" && (
                  <Flag className="size-4 shrink-0 text-accent" aria-label="Prioritert neste uke" />
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Link
        href="/mat/oppskrifter/ny"
        className={buttonVariants({ variant: "outline", className: "mt-5 w-full" })}
      >
        <Plus /> Legg til oppskrift
      </Link>
    </div>
  );
}
