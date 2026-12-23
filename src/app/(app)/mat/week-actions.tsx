"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDay } from "@/lib/dates";
import { SIMPLE_DINNERS, type ExtraUse } from "@/lib/menu/leftovers";
import type { PriceLine } from "@/lib/shopping/prices";
import { cn } from "@/lib/utils";
import { useSafeTransition } from "@/components/safe-transition";
import { addMenuToShoppingList } from "../handleliste/actions";
import { fillMissingPrices } from "../handleliste/week-actions";
import { approveMenu, dinnerAlternatives, removeMenuEntry, setBigBatch, setDinner, setPeople, type ActionResult, type Alternative } from "./actions";

export function WeekActions({ planId, status }: { planId: string; status: "draft" | "approved" }) {
  const [pending, start] = useSafeTransition();
  const [message, setMessage] = useState<string | null>(null);
  const router = useRouter();
  return (
    <div className="mt-3">
      {status === "draft" ? (
        <Button
          className="w-full"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await approveMenu(planId);
              // Straight on to the next step: the list with the sum.
              if (res.ok) router.push("/handleliste");
              else setMessage(res.error);
            })
          }
        >
          {pending ? "Lager handlelisten …" : "Godkjenn og lag handleliste"}
        </Button>
      ) : (
        <div className="flex gap-2">
          <Link href="/handleliste" className="flex h-12 flex-1 items-center justify-center rounded-md bg-primary font-medium text-primary-foreground">
            Til handlelisten
          </Link>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const res = await addMenuToShoppingList(planId);
                setMessage(res.ok ? (res.message ?? null) : res.error);
              })
            }
          >
            Oppdater den
          </Button>
        </div>
      )}
      {message && (
        <p role="status" className="mt-2 text-sm">
          {message}
        </p>
      )}
    </div>
  );
}

/** Finds prices for a new menu while they look at it, and shows them when they are ready. */
export function MenuPrices({ lines }: { lines: PriceLine[] }) {
  const router = useRouter();
  const asked = useRef(new Set<string>());
  const [busy, start] = useSafeTransition();
  const wanted = JSON.stringify(lines);
  useEffect(() => {
    // Once per thing, also when a dinner is swapped.
    const fresh = (JSON.parse(wanted) as PriceLine[]).filter((l) => !asked.current.has(`${l.name}|${l.unit}`));
    if (!fresh.length) return;
    fresh.forEach((l) => asked.current.add(`${l.name}|${l.unit}`));
    start(async () => {
      await fillMissingPrices(fresh).catch(() => null);
      router.refresh();
    });
  }, [wanted, router, start]);
  return busy ? <> · finner priser …</> : null;
}

export type DayEntry = {
  id: string;
  title: string;
  isRecipe: boolean;
  adults: number;
  children: number;
  extraUse: ExtraUse | null;
  isLeftover: boolean;
};

const USES: [ExtraUse | null, string][] = [
  [null, "Nei"],
  ["middag", "Middag til"],
  ["matpakke", "Matpakke"],
  ["fryser", "Fryser"],
];

/** One day in the menu: the dinner, and «Bytt» which opens everything that can be changed about it. */
export function DayRow({ date, label, entry, children }: { date: string; label: React.ReactNode; entry: DayEntry | null; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <li>
      <div className="flex min-h-14 items-center gap-3 py-2 pl-4 pr-2">
        {label}
        <div className="min-w-0 flex-1">{children}</div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${entry ? "Bytt" : "Velg"} middag ${formatDay(date, { weekday: "long" }).toLowerCase()}`}
          onClick={() => {
            setMessage(null);
            setOpen(!open);
          }}
          className="h-10 shrink-0 rounded-md px-3 text-sm text-muted-foreground underline active:bg-muted"
        >
          {open ? "Lukk" : entry ? "Bytt" : "Velg"}
        </button>
      </div>
      {open && (
        <DayPanel
          date={date}
          entry={entry}
          onDone={(text, close) => {
            setMessage(text);
            if (close) setOpen(false);
          }}
        />
      )}
      {message && (
        <p role="status" className="px-4 pb-3 text-sm text-muted-foreground">
          {message}
        </p>
      )}
    </li>
  );
}

function DayPanel({ date, entry, onDone }: { date: string; entry: DayEntry | null; onDone: (message: string | null, close: boolean) => void }) {
  const [options, setOptions] = useState<Alternative[] | null>(null);
  const [page, setPage] = useState(0);
  const [busy, start] = useSafeTransition();

  useEffect(() => {
    let live = true;
    dinnerAlternatives(date).then(
      (r) => live && setOptions(r),
      () => live && setOptions([]),
    );
    return () => {
      live = false;
    };
  }, [date]);

  const act = (fn: () => Promise<ActionResult>, close: boolean) =>
    start(async () => {
      const res = await fn();
      onDone(res.ok ? (res.message ?? null) : res.error, close && res.ok);
    });
  const pages = Math.max(1, Math.ceil((options?.length ?? 0) / 3));

  return (
    <div className="space-y-4 border-t border-border bg-muted/40 px-4 py-4 text-sm" aria-busy={busy}>
      <div>
        <p className="mb-2 font-medium">Forslag</p>
        {options === null ? (
          <p className="text-muted-foreground">Ser etter noe som passer …</p>
        ) : options.length === 0 ? (
          <p className="text-muted-foreground">
            Fant ingen oppskrifter som passer.{" "}
            <Link href="/mat/oppskrifter" className="underline">
              Se alle
            </Link>
          </p>
        ) : (
          <ul className="space-y-2">
            {options.slice((page % pages) * 3, (page % pages) * 3 + 3).map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => act(() => setDinner(date, { recipeId: o.id }), true)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md border border-border bg-surface px-3 py-2 text-left active:bg-muted disabled:opacity-60"
                >
                  <span>{o.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {[o.rating !== null ? `★ ${o.rating.toLocaleString("nb-NO", { maximumFractionDigits: 1 })}` : null, o.minutes ? `${o.minutes} min` : null].filter(Boolean).join(" · ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2 flex gap-4 text-muted-foreground">
          {pages > 1 && (
            <button type="button" className="py-1 underline" onClick={() => setPage(page + 1)}>
              Flere forslag
            </button>
          )}
          <Link href="/mat/oppskrifter" className="py-1 underline">
            Alle oppskrifter
          </Link>
        </div>
      </div>

      <div>
        <p className="mb-2 font-medium">Enkel ferdigmiddag</p>
        <div className="flex flex-wrap gap-2">
          {SIMPLE_DINNERS.map((d) => (
            <button key={d.title} type="button" disabled={busy} onClick={() => act(() => setDinner(date, { title: d.title }), true)} className="rounded-full border border-border bg-surface px-3 py-1.5">
              {d.title.split(/ \(| og |, | med /)[0]}
            </button>
          ))}
        </div>
      </div>

      {entry && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Stepper label="Voksne" value={entry.adults} min={entry.children ? 0 : 1} disabled={busy} onChange={(n) => act(() => setPeople([entry.id], n, entry.children), false)} />
          <Stepper label="Barn" value={entry.children} min={entry.adults ? 0 : 1} disabled={busy} onChange={(n) => act(() => setPeople([entry.id], entry.adults, n), false)} />
        </div>
      )}

      {entry?.isRecipe && (
        <div>
          <p className="mb-2 font-medium">Lag stor porsjon, resten blir</p>
          <div className="flex gap-2" role="radiogroup" aria-label="Hva resten blir">
            {USES.map(([use, label]) => (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={entry.extraUse === use}
                disabled={busy}
                onClick={() => act(() => setBigBatch(entry.id, use), false)}
                className={cn("h-10 flex-1 rounded-md border text-xs", entry.extraUse === use ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface")}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {entry && (
        <button type="button" disabled={busy} className="py-1 text-danger underline" onClick={() => act(() => removeMenuEntry(entry.id), true)}>
          Ingen middag denne dagen
        </button>
      )}
    </div>
  );
}

function Stepper({ label, value, min = 0, disabled, onChange }: { label: string; value: number; min?: number; disabled?: boolean; onChange: (n: number) => void }) {
  return (
    <span className="flex items-center gap-1">
      <span className="mr-1">{label}</span>
      <button type="button" aria-label={`Færre ${label.toLowerCase()}`} disabled={disabled || value <= min} onClick={() => onChange(value - 1)} className="grid size-10 place-items-center rounded-full border border-border bg-surface disabled:opacity-40">
        <Minus className="size-4" />
      </button>
      <span className="w-6 text-center tabular-nums">{value}</span>
      <button type="button" aria-label={`Flere ${label.toLowerCase()}`} disabled={disabled || value >= 30} onClick={() => onChange(value + 1)} className="grid size-10 place-items-center rounded-full border border-border bg-surface disabled:opacity-40">
        <Plus className="size-4" />
      </button>
    </span>
  );
}

/** In a week marked «Besøk»: who eats, on which days. The list grows with them. */
export function GuestForm({ days }: { days: { id: string; date: string; adults: number; children: number }[] }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [adults, setAdults] = useState(4);
  const [kids, setKids] = useState(1);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();
  if (!days.length) return null;
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-border bg-surface p-4 text-sm">
      <p className="font-medium">Hvor mange blir dere?</p>
      <div className="flex gap-1.5">
        {days.map((d) => {
          const on = picked.includes(d.id);
          return (
            <button
              key={d.id}
              type="button"
              aria-pressed={on}
              onClick={() => setPicked(on ? picked.filter((x) => x !== d.id) : [...picked, d.id])}
              className={cn("h-10 min-w-0 flex-1 rounded-md border text-xs", on ? "border-primary bg-primary text-primary-foreground" : "border-border")}
            >
              {formatDay(d.date, { weekday: "short" }).replace(".", "")}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Stepper label="Voksne" value={adults} min={1} onChange={setAdults} />
        <Stepper label="Barn" value={kids} onChange={setKids} />
      </div>
      <Button
        size="sm"
        className="w-full"
        disabled={busy || !picked.length}
        onClick={() =>
          start(async () => {
            const res = await setPeople(picked, adults, kids);
            setMessage(res.ok ? (res.message ?? null) : res.error);
            if (res.ok) setPicked([]);
          })
        }
      >
        {picked.length ? "Lagre antallet" : "Velg dagene først"}
      </Button>
      {message && (
        <p role="status" className="text-muted-foreground">
          {message}
        </p>
      )}
    </div>
  );
}
