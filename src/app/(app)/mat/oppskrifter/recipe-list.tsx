"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { searchRecipes, type Searchable } from "@/lib/recipes/search";
import { cn } from "@/lib/utils";

type Choice = { label: string; href: string; active: boolean };
type Props = {
  groups: Choice[];
  sorts: Choice[];
  filters: Choice[];
  recipes: (Searchable & { id: string; row: React.ReactNode })[];
  /** Shown when there is nothing to search in. */
  empty: React.ReactNode;
};

/** The recipes with a search field on top. The search is kept in the address, so it is still there after a look at a recipe. */
export function RecipeList({ groups, sorts, filters, recipes, empty }: Props) {
  const params = useSearchParams();
  const [query, setQuery] = useState(params.get("sok") ?? "");
  const found = searchRecipes(recipes, query);

  const withSearch = (href: string, search: string) => {
    if (!search.trim()) return href;
    return `${href}${href.includes("?") ? "&" : "?"}sok=${encodeURIComponent(search.trim())}`;
  };

  function search(value: string) {
    setQuery(value);
    const rest = new URLSearchParams(params);
    rest.delete("sok");
    const others = rest.toString();
    window.history.replaceState(null, "", withSearch(`/mat/oppskrifter${others ? `?${others}` : ""}`, value));
  }

  return (
    <>
      <form
        role="search"
        className="relative mb-3"
        onSubmit={(e) => {
          e.preventDefault();
          // Puts the keyboard away.
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          aria-label="Søk i oppskrifter"
          placeholder="Søk etter rett eller ingrediens"
          maxLength={100}
          value={query}
          onChange={(e) => search(e.target.value)}
          className="h-11 w-full appearance-none rounded-md border border-transparent bg-muted pl-9 pr-11 text-base placeholder:text-muted-foreground focus:border-accent focus:outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <button type="button" aria-label="Tøm søket" onClick={() => search("")} className="absolute right-0 top-0 flex size-11 items-center justify-center text-muted-foreground">
            <X className="size-4" />
          </button>
        )}
      </form>

      <nav aria-label="Type oppskrift" className="-mx-5 mb-4 flex gap-5 overflow-x-auto border-b border-border px-5">
        {groups.map((g) => (
          <Link
            key={g.label}
            href={withSearch(g.href, query)}
            aria-current={g.active ? "page" : undefined}
            className={cn("-mb-px shrink-0 border-b-2 py-2.5 text-sm", g.active ? "border-foreground font-medium" : "border-transparent text-muted-foreground")}
          >
            {g.label}
          </Link>
        ))}
      </nav>

      <div className="mb-4 flex gap-2 overflow-x-auto">
        {sorts.map((s) => (
          <Link
            key={s.label}
            href={withSearch(s.href, query)}
            className={cn("shrink-0 rounded-full border px-4 py-2 text-sm", s.active ? "border-foreground bg-surface font-medium" : "border-border text-muted-foreground")}
          >
            {s.label}
          </Link>
        ))}
      </div>
      <div className="-mt-2 mb-4 flex items-center justify-between gap-3 text-sm text-muted-foreground">
        <span className="shrink-0" role="status">
          {found.length} {found.length === 1 ? "oppskrift" : "oppskrifter"}
        </span>
        <span className="flex flex-wrap justify-end gap-2">
          {filters.map((f) => (
            <Link key={f.label} href={withSearch(f.href, query)} className={cn("rounded-full px-3 py-1", f.active ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>
              {f.label}
            </Link>
          ))}
        </span>
      </div>

      {recipes.length === 0 ? (
        empty
      ) : found.length === 0 ? (
        <EmptyState icon={<Search />} title={`Ingen treff på «${query.trim()}»`}>
          {filters.some((f) => f.active) || !groups[0].active ? "Prøv et annet ord, eller let i alle oppskriftene." : "Prøv et annet ord eller en ingrediens."}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          {found.map((r) => (
            <li key={r.id} className="flex items-center pr-1.5">
              {r.row}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
