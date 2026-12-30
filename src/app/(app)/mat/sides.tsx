"use client";

import { useEffect, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { useSafeTransition } from "@/components/safe-transition";
import type { SideChoices, SideOption } from "@/lib/menu/sides";
import { cn } from "@/lib/utils";
import { dinnerSides, setSide } from "./actions";

/** «Legg til Grønn salat»: something beside the dinner, a tap each. Nothing is added by itself. */
export function Sides({ entryId, addMissing }: { entryId: string; addMissing?: boolean }) {
  const [choices, setChoices] = useState<SideChoices | null | "failed">(null);
  const [open, setOpen] = useState<"sides" | "desserts" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();

  useEffect(() => {
    let live = true;
    dinnerSides(entryId).then(
      (r) => live && setChoices(r ?? "failed"),
      () => live && setChoices("failed"),
    );
    return () => {
      live = false;
    };
  }, [entryId]);

  if (choices === null) return <p className="text-muted-foreground">Ser etter noe som passer til …</p>;
  if (choices === "failed") return <p className="text-muted-foreground">Fikk ikke hentet siderettene. Prøv igjen om litt.</p>;

  const pick = (side: SideOption, on: boolean) =>
    start(async () => {
      const res = await setSide(entryId, side.id, on, addMissing);
      setMessage(res.ok ? (res.message ?? null) : res.error);
      if (res.ok && res.choices) setChoices(res.choices);
    });
  const { chosen, suggested, sides, desserts } = choices;
  const add = (list: SideOption[]) => (
    <div className="flex flex-wrap gap-2">
      {list.map((s) => (
        <button
          key={s.id}
          type="button"
          disabled={busy}
          aria-label={`Legg til ${s.title}`}
          onClick={() => pick(s, true)}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-surface px-4 py-2 text-left active:bg-muted disabled:opacity-60"
        >
          <Plus className="size-4 shrink-0 text-accent" aria-hidden />
          {s.title}
        </button>
      ))}
    </div>
  );
  const groups = [
    ["sides", suggested.length || chosen.length ? "Flere sideretter" : "Sideretter", sides],
    ["desserts", "Dessert", desserts],
  ] as const;

  return (
    <div className="space-y-3" aria-busy={busy}>
      {chosen.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border bg-surface">
          {chosen.map((s) => (
            <li key={s.id} className="flex min-h-11 items-center gap-2 pl-3">
              <Check className="size-4 shrink-0 text-success" aria-hidden />
              <span className="min-w-0 flex-1">{s.title}</span>
              <button type="button" disabled={busy} aria-label={`Ta bort ${s.title}`} onClick={() => pick(s, false)} className="grid size-11 shrink-0 place-items-center text-muted-foreground active:bg-muted">
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {suggested.length > 0 && (
        <div>
          <p className="mb-2 text-muted-foreground">{chosen.length ? "Passer også til" : "Passer til"}</p>
          {add(suggested)}
        </div>
      )}
      {groups.some(([, , list]) => list.length > 0) && (
        <div className="flex gap-4">
          {groups.map(
            ([key, label, list]) =>
              list.length > 0 && (
                <button key={key} type="button" aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)} className={cn("min-h-9 py-1 underline", open === key ? "font-medium" : "text-muted-foreground")}>
                  {label}
                </button>
              ),
          )}
        </div>
      )}
      {open && add(open === "sides" ? sides : desserts)}
      {!chosen.length && !suggested.length && !sides.length && !desserts.length && (
        <p className="text-muted-foreground">Dere har ingen sideretter eller desserter ennå. Legg dem til blant oppskriftene.</p>
      )}
      {message && (
        <p role="status" className="text-muted-foreground">
          {message}
        </p>
      )}
    </div>
  );
}
