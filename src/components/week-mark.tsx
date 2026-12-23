"use client";

import { useOptimistic } from "react";
import { markWeek } from "@/app/(app)/handleliste/week-actions";
import { cn } from "@/lib/utils";
import { useSafeTransition } from "@/components/safe-transition";

type Kind = "besok" | "spesiell";
const KINDS: [Kind, string][] = [
  ["besok", "Besøk"],
  ["spesiell", "Spesiell uke"],
];

/** One tap: this week is allowed to cost more. */
export function WeekMark({ weekStart, kind }: { weekStart: string; kind: Kind | null }) {
  const [value, setValue] = useOptimistic(kind);
  const [, start] = useSafeTransition();
  return (
    <div className="flex gap-2">
      {KINDS.map(([k, label]) => (
        <button
          key={k}
          type="button"
          aria-pressed={value === k}
          onClick={() =>
            start(async () => {
              const next = value === k ? null : k;
              setValue(next);
              await markWeek(weekStart, next);
            })
          }
          className={cn("rounded-full border px-3 py-1.5 text-xs", value === k ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
