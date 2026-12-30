"use client";

import { useEffect, useOptimistic, useRef, useState } from "react";
import Link from "next/link";
import { GripVertical, Moon } from "lucide-react";
import { useSafeTransition } from "@/components/safe-transition";
import { showToast } from "@/components/toast";
import { formatDay } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { moveMenuEntry } from "./actions";
import { DinnerPanel, type DayEntry } from "./dinner-panel";

/** A dish that must be started the evening before. */
export type StartEarly = { title: string; href: string };
type Dinner = { entry: DayEntry | null; startEarly: StartEarly | null; content: React.ReactNode };
export type Day = Dinner & { date: string; label: React.ReactNode };

type Drag = { from: string; over: string; dy: number };

const weekday = (date: string) => formatDay(date, { weekday: "long" }).toLowerCase();

/** The dinners change places; the days stay where they are. */
function trade(days: Day[], [from, to]: [string, string]): Day[] {
  const a = days.find((d) => d.date === from);
  const b = days.find((d) => d.date === to);
  if (!a || !b) return days;
  const put = (day: Day, { entry, startEarly, content }: Dinner): Day => ({ ...day, entry, startEarly, content });
  return days.map((d) => (d === a ? put(a, b) : d === b ? put(b, a) : d));
}

/**
 * The week, a row per day. The handle drags a dinner to another day (the arrow keys do the same), and the button
 * opens everything else that can be changed about it.
 */
export function WeekList({ days: saved, dayAfter, ordered, ai, sidesFor }: { days: Day[]; dayAfter: StartEarly | null; ordered: boolean; ai: boolean; sidesFor: string | null }) {
  const [days, tradeNow] = useOptimistic(saved, trade);
  const [busy, start] = useSafeTransition();
  const [open, setOpen] = useState<string | null>(saved.some((d) => d.date === sidesFor && d.entry) ? sidesFor : null);
  const [message, setMessage] = useState<{ date: string; text: string } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const pointer = useRef<{ from: string; startY: number; y: number; moved: boolean } | null>(null);
  const focusNext = useRef<string | null>(null);

  function move(from: string, to: string) {
    setOpen(null);
    setMessage(null);
    start(async () => {
      tradeNow([from, to]);
      const res = await moveMenuEntry(from, to);
      showToast(res.ok ? (res.message ?? "Flyttet.") : res.error);
    });
  }

  /** Which day the finger is over, and how far the dinner has come. In page coordinates, since the page may scroll. */
  function follow() {
    const p = pointer.current;
    const ul = list.current;
    if (!p || !ul) return;
    const y = p.y + window.scrollY;
    if (Math.abs(y - p.startY) > 6) p.moved = true;
    const rows = [...ul.children].map((el) => ({ date: (el as HTMLElement).dataset.date!, box: el.getBoundingClientRect() }));
    const over = rows.find((r) => p.y < r.box.bottom) ?? rows[rows.length - 1];
    const own = rows.find((r) => r.date === p.from)!;
    const frame = ul.getBoundingClientRect();
    const dy = Math.min(frame.bottom - own.box.bottom, Math.max(frame.top - own.box.top, y - p.startY));
    setDrag({ from: p.from, over: over.date, dy });
  }

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    // Near the top or the menu at the bottom the page scrolls along.
    const timer = setInterval(() => {
      const y = pointer.current?.y;
      if (y === undefined) return;
      const step = y < 80 ? -8 : y > window.innerHeight - 130 ? 8 : 0;
      if (!step) return;
      const before = window.scrollY;
      window.scrollBy({ top: step, behavior: "instant" });
      if (window.scrollY !== before) follow();
    }, 16);
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      pointer.current = null;
      setDrag(null);
    };
    window.addEventListener("keydown", cancel);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", cancel);
    };
  }, [dragging]);

  // After a move with the keyboard the handle has gone with the dinner.
  useEffect(() => {
    if (!focusNext.current) return;
    list.current?.querySelector<HTMLElement>(`[data-date="${focusNext.current}"] [data-handle]`)?.focus();
    focusNext.current = null;
  }, [days]);

  function drop() {
    const p = pointer.current;
    const to = drag?.over;
    pointer.current = null;
    setDrag(null);
    if (!p) return;
    if (!p.moved) showToast("Hold på ikonet, og dra middagen til dagen den skal bytte med.");
    else if (to && to !== p.from) move(p.from, to);
  }

  return (
    <ul ref={list} className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
      {days.map(({ date, label, entry, content }, i) => {
        const tonight = i + 1 < days.length ? days[i + 1].startEarly : dayAfter;
        const lifted = drag?.from === date;
        const target = !!drag && drag.over === date && drag.from !== date;
        return (
          <li key={date} data-date={date} className={cn("relative", target && "bg-accent-soft", lifted && "z-10")}>
            <div className="flex min-h-14 items-center gap-1 py-2 pl-4 pr-2">
              {label}
              <div
                style={lifted ? { transform: `translateY(${drag.dy}px)` } : undefined}
                className={cn("flex min-w-0 flex-1 items-center gap-1", lifted && "pointer-events-none rounded-md bg-surface py-1 shadow-lg ring-1 ring-border")}
              >
                {entry ? (
                  <button
                    type="button"
                    data-handle
                    aria-label={`Flytt ${entry.title} fra ${weekday(date)}. Dra den, eller bruk pil opp og ned.`}
                    onPointerDown={(e) => {
                      if (busy || pointer.current || e.button !== 0) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      pointer.current = { from: date, startY: e.clientY + window.scrollY, y: e.clientY, moved: false };
                      setOpen(null);
                      setMessage(null);
                      setDrag({ from: date, over: date, dy: 0 });
                    }}
                    onPointerMove={(e) => {
                      if (!pointer.current) return;
                      pointer.current.y = e.clientY;
                      follow();
                    }}
                    onPointerUp={drop}
                    onPointerCancel={() => {
                      pointer.current = null;
                      setDrag(null);
                    }}
                    onContextMenu={(e) => e.preventDefault()}
                    onKeyDown={(e) => {
                      const to = e.key === "ArrowUp" ? days[i - 1] : e.key === "ArrowDown" ? days[i + 1] : null;
                      if (!to) return;
                      e.preventDefault();
                      if (busy) return;
                      focusNext.current = to.date;
                      move(date, to.date);
                    }}
                    className="pointer-events-auto grid h-11 w-9 shrink-0 cursor-grab touch-none select-none place-items-center rounded-md text-foreground/70 [-webkit-touch-callout:none] active:cursor-grabbing active:bg-muted"
                  >
                    <GripVertical className="size-5" aria-hidden />
                  </button>
                ) : (
                  <span className="w-9 shrink-0" />
                )}
                <div className="min-w-0 flex-1">{content}</div>
              </div>
              <button
                type="button"
                aria-expanded={open === date}
                aria-label={`${entry ? "Endre" : "Velg"} middag ${weekday(date)}`}
                onClick={() => {
                  setMessage(null);
                  setOpen(open === date ? null : date);
                }}
                className={cn("h-10 shrink-0 rounded-md px-2 text-sm text-muted-foreground underline active:bg-muted", lifted && "invisible")}
              >
                {open === date ? "Lukk" : entry ? "Endre" : "Velg"}
              </button>
            </div>
            {tonight && (
              <Link href={tonight.href} className="flex items-start gap-2 px-4 pb-3 text-sm">
                <Moon className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                <span>
                  I kveld: gjør klar {tonight.title} til {i + 1 < days.length ? weekday(days[i + 1].date) : "mandag"}
                </span>
              </Link>
            )}
            {open === date && (
              <div className="border-t border-border bg-muted/40 px-4 py-4">
                <DinnerPanel
                  date={date}
                  entry={entry}
                  ordered={ordered}
                  ai={ai}
                  startOpen
                  tab={date === sidesFor ? "tilbehor" : "bytt"}
                  onChosen={(text) => setMessage(text ? { date, text } : null)}
                  onDone={(text, done) => {
                    if (text || !done) setMessage(text ? { date, text } : null);
                    if (done) setOpen(null);
                  }}
                />
              </div>
            )}
            {message?.date === date && (
              <p role="status" className="px-4 pb-3 text-sm text-muted-foreground">
                {message.text}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
