"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { formatDay } from "@/lib/dates";
import type { PriceLine } from "@/lib/shopping/prices";
import { cn } from "@/lib/utils";
import { useSafeTransition } from "@/components/safe-transition";
import { addMenuToShoppingList } from "../handleliste/actions";
import { fillMissingPrices } from "../handleliste/week-actions";
import { approveMenu, setPeople } from "./actions";
import { DinnerPanel, Stepper, type DayEntry } from "./dinner-panel";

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

/** One day in the menu: the dinner, and a button that opens everything that can be changed about it. */
export function DayRow({ date, label, entry, ordered, ai, children }: { date: string; label: React.ReactNode; entry: DayEntry | null; ordered: boolean; ai: boolean; children: React.ReactNode }) {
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
          aria-label={`${entry ? "Endre" : "Velg"} middag ${formatDay(date, { weekday: "long" }).toLowerCase()}`}
          onClick={() => {
            setMessage(null);
            setOpen(!open);
          }}
          className="h-10 shrink-0 rounded-md px-3 text-sm text-muted-foreground underline active:bg-muted"
        >
          {open ? "Lukk" : entry ? "Endre" : "Velg"}
        </button>
      </div>
      {open && (
        <div className="border-t border-border bg-muted/40 px-4 py-4">
          <DinnerPanel
            date={date}
            entry={entry}
            ordered={ordered}
            ai={ai}
            startOpen
            onDone={(text, done) => {
              setMessage(text);
              if (done) setOpen(false);
            }}
          />
        </div>
      )}
      {message && (
        <p role="status" className="px-4 pb-3 text-sm text-muted-foreground">
          {message}
        </p>
      )}
    </li>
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
