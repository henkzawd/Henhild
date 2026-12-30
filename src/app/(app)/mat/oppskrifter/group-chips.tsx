"use client";

import { cn } from "@/lib/utils";

type Props<T extends string> = { legend: string; hint?: string; options: readonly T[]; labels: Record<T, string>; value: readonly string[]; onChange: (next: T[]) => void };

/** Choose one or more. What was chosen first stays first. */
export function GroupChips<T extends string>({ legend, hint, options, labels, value, onChange }: Props<T>) {
  return (
    <fieldset>
      <legend className="text-sm text-muted-foreground">{legend}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((o) => {
          const on = value.includes(o);
          return (
            <button
              key={o}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? (value.filter((v) => v !== o) as T[]) : ([...value, o] as T[]))}
              className={cn("min-h-11 rounded-full border px-4 text-sm", on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface")}
            >
              {labels[o]}
            </button>
          );
        })}
      </div>
      {hint && <p className="mt-2 text-sm text-muted-foreground">{hint}</p>}
    </fieldset>
  );
}
