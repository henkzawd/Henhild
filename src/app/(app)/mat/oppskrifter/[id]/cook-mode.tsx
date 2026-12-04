"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Timer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type CookIngredient = { id: string; amount: string; name: string; optional: boolean };

/** Finds a time in a step ("stek i 10–12 minutter", "1 time") so a timer can be started. Uses the longest given. */
export function minutesIn(step: string): number | null {
  const m = step.match(/(\d+)(?:\s*[–-]\s*(\d+))?\s*(min(?:utt(?:er)?)?|timer?)\b/i);
  if (!m) return null;
  const n = Number(m[2] ?? m[1]);
  return /^t/i.test(m[3]) ? n * 60 : n;
}

/** Keeps the phone screen on while cooking, where the browser supports it. */
function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    const take = () =>
      navigator.wakeLock
        .request("screen")
        .then((l) => (lock = l))
        .catch(() => {});
    take();
    // The lock is dropped when the app is hidden; take it again when it comes back.
    const onVisible = () => document.visibilityState === "visible" && take();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release().catch(() => {});
    };
  }, [active]);
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Full-screen cooking view: big text, ingredients first, then one step at a time. */
export function CookMode({ title, portions, ingredients, steps, onClose }: { title: string; portions: string; ingredients: CookIngredient[]; steps: string[]; onClose: () => void }) {
  const [page, setPage] = useState(0); // 0 = ingredients, 1..n = steps
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [timer, setTimer] = useState<{ left: number; label: string } | null>(null);
  const done = useRef(false);
  useWakeLock(true);

  useEffect(() => {
    if (!timer || timer.left <= 0) return;
    const t = setTimeout(() => setTimer((x) => (x ? { ...x, left: x.left - 1 } : x)), 1000);
    return () => clearTimeout(t);
  }, [timer]);
  useEffect(() => {
    if (timer?.left === 0 && !done.current) {
      done.current = true;
      navigator.vibrate?.([400, 200, 400, 200, 400]);
    }
  }, [timer]);

  const total = steps.length;
  const step = page > 0 ? steps[page - 1] : null;
  const minutes = step ? minutesIn(step) : null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background" role="dialog" aria-modal="true" aria-label={`Lag ${title}`}>
      <header className="flex items-center gap-3 px-5 pb-3 pt-[calc(env(safe-area-inset-top)+1rem)]">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-muted-foreground">{title}</p>
          <p className="font-medium">{page === 0 ? `Ingredienser · ${portions}` : `Steg ${page} av ${total}`}</p>
        </div>
        <button type="button" aria-label="Lukk" onClick={onClose} className="grid size-11 place-items-center rounded-full bg-muted">
          <X className="size-5" />
        </button>
      </header>
      <div className="h-1 bg-muted">
        <div className="h-full bg-primary transition-all" style={{ width: `${(page / Math.max(1, total)) * 100}%` }} />
      </div>

      <main className="flex-1 overflow-y-auto px-5 py-6">
        {page === 0 ? (
          <ul className="space-y-1">
            {ingredients.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  onClick={() => setChecked((s) => (s.has(i.id) ? new Set([...s].filter((x) => x !== i.id)) : new Set(s).add(i.id)))}
                  className={cn("flex w-full items-baseline gap-4 rounded-md px-2 py-3 text-left text-xl", checked.has(i.id) && "text-muted-foreground line-through")}
                >
                  <span className="w-24 shrink-0 text-right tabular-nums">{i.amount}</span>
                  <span>
                    {i.name}
                    {i.optional && <span className="text-base text-muted-foreground"> (valgfritt)</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div>
            <p className="text-2xl leading-relaxed">{step}</p>
            {minutes && !timer && (
              <Button variant="outline" className="mt-6" onClick={() => ((done.current = false), setTimer({ left: minutes * 60, label: `Steg ${page}` }))}>
                <Timer /> Start tidtaker {minutes} min
              </Button>
            )}
          </div>
        )}
      </main>

      {timer && (
        <div className={cn("mx-5 mb-3 flex items-center justify-between rounded-lg px-4 py-3", timer.left === 0 ? "bg-danger text-white" : "bg-accent-soft")}>
          <span className="text-sm">{timer.left === 0 ? `${timer.label}: ferdig!` : timer.label}</span>
          <span className="text-2xl font-medium tabular-nums">{clock(timer.left)}</span>
          <button type="button" className="text-sm underline" onClick={() => setTimer(null)}>
            {timer.left === 0 ? "OK" : "Stopp"}
          </button>
        </div>
      )}

      <footer className="flex gap-3 px-5 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
        <Button variant="outline" className="h-16 flex-1 text-lg" disabled={page === 0} onClick={() => setPage(page - 1)}>
          <ChevronLeft /> Forrige
        </Button>
        {page < total ? (
          <Button className="h-16 flex-1 text-lg" onClick={() => setPage(page + 1)}>
            {page === 0 ? "Start" : "Neste"} <ChevronRight />
          </Button>
        ) : (
          <Button className="h-16 flex-1 text-lg" onClick={onClose}>
            Ferdig
          </Button>
        )}
      </footer>
    </div>
  );
}
