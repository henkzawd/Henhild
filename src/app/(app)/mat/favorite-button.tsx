"use client";

import { useOptimistic } from "react";
import { Heart } from "lucide-react";
import { useSafeTransition } from "@/components/safe-transition";
import { showToast } from "@/components/toast";
import { cn } from "@/lib/utils";
import { setFavorite } from "./actions";

export function FavoriteButton({ recipeId, title, favorite, className }: { recipeId: string; title: string; favorite: boolean; className?: string }) {
  const [on, setOn] = useOptimistic(favorite);
  const [, start] = useSafeTransition();
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${title} er en favoritt`}
      onClick={() =>
        start(async () => {
          setOn(!on);
          const res = await setFavorite(recipeId, !on);
          if (!res.ok) showToast(res.error);
        })
      }
      className={cn("grid size-11 shrink-0 place-items-center rounded-full active:bg-muted", className)}
    >
      <Heart className={cn("size-5", on ? "fill-accent text-accent" : "text-muted-foreground")} strokeWidth={1.5} />
    </button>
  );
}
