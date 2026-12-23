"use client";

import Link from "next/link";
import { useState } from "react";
import { Lightbulb, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addMissingToList, suggestMealIdeas } from "../grocery-ai-actions";
import type { MealIdea } from "@/lib/ai/groceries";
import { useSafeTransition } from "@/components/safe-transition";

/** Dinner ideas from what the family usually buys; what's missing can go straight on the shopping list. */
export function MealIdeas() {
  const [ideas, setIdeas] = useState<MealIdea[] | null>(null);
  const [wishes, setWishes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [busy, start] = useSafeTransition();

  return (
    <section className="rounded-lg border border-border bg-surface p-4 text-sm">
      <div className="flex items-start gap-3">
        <Lightbulb className="mt-0.5 size-5 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">Middagsideer fra det dere pleier å kjøpe</p>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                setError(null);
                const res = await suggestMealIdeas(wishes);
                if (res.ok) setIdeas(res.data);
                else setError(res.error);
              });
            }}
          >
            <Input placeholder="F.eks. «noe raskt»" value={wishes} onChange={(e) => setWishes(e.target.value)} />
            <Button size="sm" disabled={busy}>
              {busy ? "Tenker …" : ideas ? "Nye" : "Gi ideer"}
            </Button>
          </form>
          {error && <p className="mt-2 text-danger">{error}</p>}
          {ideas && (
            <ul className="mt-3 space-y-3">
              {ideas.map((idea) => (
                <li key={idea.tittel} className="border-t border-border pt-3">
                  <p className="font-medium">
                    {idea.oppskrift_id ? (
                      <Link href={`/mat/oppskrifter/${idea.oppskrift_id}`} className="underline">
                        {idea.tittel}
                      </Link>
                    ) : (
                      idea.tittel
                    )}
                    {idea.tid_min ? <span className="font-normal text-muted-foreground"> · {idea.tid_min} min</span> : null}
                  </p>
                  <p className="text-muted-foreground">{idea.hvorfor}</p>
                  {idea.mangler.length > 0 ? (
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <span className="text-muted-foreground">Mangler: {idea.mangler.join(", ")}</span>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy || added.has(idea.tittel)}
                        onClick={() =>
                          start(async () => {
                            const res = await addMissingToList(idea.mangler);
                            if (res.ok) setAdded((s) => new Set(s).add(idea.tittel));
                            else setError(res.error);
                          })
                        }
                      >
                        <Plus /> {added.has(idea.tittel) ? "Lagt til" : "Til handlelisten"}
                      </Button>
                    </div>
                  ) : (
                    <p className="mt-1 text-muted-foreground">Dere har trolig alt.</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
