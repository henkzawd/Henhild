import type { Metadata } from "next";
import Link from "next/link";
import { ChefHat, Clock, Flag, Plus } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { Stars } from "@/components/stars";
import { listRecipes, type RecipeListItem } from "@/lib/recipes/queries";
import { MEAL_GROUPS, MEAL_LABELS, MEALS, type Meal } from "@/lib/recipes/meals";
import { ODA_FAVORITE_TAG } from "@/lib/recipes/types";
import { DIFFICULTY_LABELS } from "@/lib/recipes/time";
import { createClient } from "@/lib/supabase/server";
import { restoreRecipe } from "../actions";
import { FavoriteButton } from "../favorite-button";
import { RecipeList } from "./recipe-list";

export const metadata: Metadata = { title: "Oppskrifter" };

const SORTS = {
  navn: { label: "A–Å" },
  raskest: { label: "Raskest" },
  aktiv: { label: "Minst kjøkkentid" },
  rating: { label: "Best likt" },
  oftest: { label: "Oftest" },
  lenge: { label: "Lenge siden" },
} as const;
type SortKey = keyof typeof SORTS;

function sortRecipes(list: RecipeListItem[], sort: SortKey) {
  const copy = [...list];
  const minutes = (n: number | null) => n ?? 9999;
  if (sort === "raskest") copy.sort((a, b) => minutes(a.total_minutes) - minutes(b.total_minutes));
  if (sort === "aktiv") copy.sort((a, b) => minutes(a.active_minutes) - minutes(b.active_minutes));
  if (sort === "rating") copy.sort((a, b) => Number(b.favorite) - Number(a.favorite) || (b.stats?.avg_rating ?? 0) - (a.stats?.avg_rating ?? 0));
  if (sort === "oftest") copy.sort((a, b) => (b.stats?.times_cooked ?? 0) - (a.stats?.times_cooked ?? 0));
  if (sort === "lenge")
    copy.sort((a, b) => (a.stats?.last_cooked_on ?? "0000").localeCompare(b.stats?.last_cooked_on ?? "0000"));
  return copy;
}

export default async function RecipesPage({ searchParams }: PageProps<"/mat/oppskrifter">) {
  const { gruppe, sort: rawSort, enkel, oda, favoritter } = await searchParams;
  const sort: SortKey = typeof rawSort === "string" && rawSort in SORTS ? (rawSort as SortKey) : "navn";
  const group = MEALS.find((m) => m === gruppe) ?? null;
  const onlyEasy = enkel === "1";
  const onlyOda = oda === "1";
  const onlyFavorites = favoritter === "1";
  const supabase = await createClient();
  const [all, { data: removed }] = await Promise.all([
    listRecipes(),
    supabase.from("recipes").select("id, title").eq("archived", true).eq("one_off", false).order("updated_at", { ascending: false }).limit(30),
  ]);
  const filtered = all
    .filter((r) => !group || r.meals.includes(group))
    .filter((r) => !onlyEasy || r.difficulty === "enkel")
    .filter((r) => !onlyFavorites || r.favorite)
    .filter((r) => !onlyOda || r.tags.includes(ODA_FAVORITE_TAG));
  const recipes = sortRecipes(filtered, sort);
  const href = (s: SortKey, easy: boolean, odaOnly = onlyOda, favoritesOnly = onlyFavorites, meal: Meal | null = group) => {
    const params = new URLSearchParams();
    if (meal) params.set("gruppe", meal);
    if (s !== "navn") params.set("sort", s);
    if (easy) params.set("enkel", "1");
    if (odaOnly) params.set("oda", "1");
    if (favoritesOnly) params.set("favoritter", "1");
    const q = params.toString();
    return q ? `/mat/oppskrifter?${q}` : "/mat/oppskrifter";
  };

  return (
    <div className="px-5">
      <RecipeList
        groups={[null, ...MEALS].map((m) => ({ label: m ? MEAL_GROUPS[m] : "Alle", href: href(sort, onlyEasy, onlyOda, onlyFavorites, m), active: group === m }))}
        sorts={(Object.keys(SORTS) as SortKey[]).map((key) => ({ label: SORTS[key].label, href: href(key, onlyEasy), active: sort === key }))}
        filters={[
          { label: "Favoritter", href: href(sort, onlyEasy, onlyOda, !onlyFavorites), active: onlyFavorites },
          { label: "Oda-favoritter", href: href(sort, onlyEasy, !onlyOda), active: onlyOda },
          { label: "Bare enkle", href: href(sort, !onlyEasy), active: onlyEasy },
        ]}
        empty={
          <EmptyState icon={<ChefHat />} title={onlyFavorites ? "Ingen favoritter her ennå" : all.length ? "Ingen oppskrifter her ennå" : "Ingen oppskrifter ennå"}>
            {onlyFavorites ? "Trykk på hjertet ved en oppskrift dere liker." : "Lim inn en lenke til en oppskrift du liker, eller skriv inn en selv."}
          </EmptyState>
        }
        recipes={recipes.map((r) => ({
          id: r.id,
          title: r.title,
          keywords: [r.description, ...r.meals.map((m) => MEAL_LABELS[m as Meal]), ...r.tags, ...r.ingredientNames].filter(Boolean).join(" "),
          row: (
            <>
              <Link href={`/mat/oppskrifter/${r.id}`} className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-3 pl-4 pr-1 active:bg-muted">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{r.title}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
                    {r.total_minutes && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3.5" />
                        {r.total_minutes} min
                        {r.active_minutes != null && r.active_minutes < r.total_minutes && (
                          <span className="text-muted-foreground/80">({r.active_minutes} aktiv)</span>
                        )}
                      </span>
                    )}
                    {r.difficulty && r.difficulty !== "enkel" && <span>{DIFFICULTY_LABELS[r.difficulty]}</span>}
                    <Stars value={r.stats?.avg_rating ?? null} />
                    {(r.stats?.times_cooked ?? 0) > 0 && <span>Laget {r.stats!.times_cooked}×</span>}
                    {!group && r.meals.join() !== "middag" && <span>{r.meals.map((m) => MEAL_LABELS[m as Meal]).join(" · ")}</span>}
                    {r.tags.includes(ODA_FAVORITE_TAG) && (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-foreground">Oda-favoritt</span>
                    )}
                  </p>
                </div>
                {r.priority === "next_week" && (
                  <Flag className="size-4 shrink-0 text-accent" aria-label="Prioritert neste uke" />
                )}
              </Link>
              <FavoriteButton recipeId={r.id} title={r.title} favorite={r.favorite} />
            </>
          ),
        }))}
      />

      <Link
        href="/mat/oppskrifter/ny"
        className={buttonVariants({ variant: "outline", className: "mt-5 w-full" })}
      >
        <Plus /> Legg til oppskrift
      </Link>

      {(removed ?? []).length > 0 && (
        <details id="fjernet" className="mt-6 mb-6 rounded-lg border border-border bg-surface p-4 text-sm">
          <summary className="cursor-pointer font-medium">Fjernede oppskrifter ({removed!.length})</summary>
          <ul className="mt-2 divide-y divide-border">
            {removed!.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1 truncate">{r.title}</span>
                <form action={restoreRecipe.bind(null, r.id as string)}>
                  <button className="font-medium underline">Hent tilbake</button>
                </form>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
