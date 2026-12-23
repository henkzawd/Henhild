import { TIME_ZONE } from "@/lib/dates";

export type Recurrence = "none" | "daily" | "weekly" | "monthly" | "yearly" | "after_done";

type Parts = { year: number; month: number; day: number; hour: number; minute: number };

/** Wall-clock time in Oslo for an instant. */
export function osloParts(date: Date): Parts {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute };
}

/** The instant when the Oslo wall clock shows these parts (handles summer/winter time). */
export function fromOsloParts({ year, month, day, hour, minute }: Parts): Date {
  // Normalise overflowing values (e.g. day 32) through UTC first.
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute));
  let result = guess;
  for (let i = 0; i < 2; i++) {
    const shown = osloParts(result);
    const shownUtc = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute);
    result = new Date(result.getTime() + (guess.getTime() - shownUtc));
  }
  return result;
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * The day of the month a date stands for. In a short month a task for the 31st lands on the 28th or 30th; monthDay
 * is what it was set to, and counts as long as the date still is that shortened day (nobody has moved it since).
 */
export function dayOfMonth(date: Date, monthDay: number | null | undefined): number {
  const p = osloParts(date);
  return monthDay && monthDay > p.day && p.day === daysInMonth(p.year, p.month) ? monthDay : p.day;
}

/** Moves a date by whole calendar steps in Oslo time, keeping the time of day (and the day of the month where it exists). */
export function step(date: Date, recurrence: Exclude<Recurrence, "none">, n: number, monthDay?: number | null): Date {
  const p = osloParts(date);
  const wanted = dayOfMonth(date, monthDay);
  switch (recurrence) {
    case "daily":
    case "after_done":
      return fromOsloParts({ ...p, day: p.day + n });
    case "weekly":
      return fromOsloParts({ ...p, day: p.day + 7 * n });
    case "monthly": {
      const total = p.month - 1 + n;
      const year = p.year + Math.floor(total / 12);
      const month = (((total % 12) + 12) % 12) + 1;
      // 31 January + 1 month = 28/29 February, not 3 March.
      return fromOsloParts({ ...p, year, month, day: Math.min(wanted, daysInMonth(year, month)) });
    }
    case "yearly":
      return fromOsloParts({ ...p, year: p.year + n, day: Math.min(wanted, daysInMonth(p.year + n, p.month)) });
  }
}

/**
 * When the task is due next after being done.
 * - Fixed schedules ("hver mandag", "1. hver måned") keep their rhythm; missed rounds are skipped.
 * - "after_done" counts from when it was actually done ("6 uker etter sist").
 * Returns null for one-off tasks.
 */
export function nextDue(
  task: { recurrence: Recurrence; recurrence_interval: number; due_at: string | null; month_day?: number | null },
  doneAt: Date,
): Date | null {
  if (task.recurrence === "none") return null;
  const n = Math.max(1, task.recurrence_interval);
  const anchor = task.due_at ? new Date(task.due_at) : doneAt;

  if (task.recurrence === "after_done") {
    // Keep the usual time of day, but count days from when it was done.
    const done = osloParts(doneAt);
    const time = osloParts(anchor);
    return fromOsloParts({ ...done, hour: time.hour, minute: time.minute, day: done.day + n });
  }

  const monthDay = dayOfMonth(anchor, task.month_day);
  let next = step(anchor, task.recurrence, n, monthDay);
  let guard = 0;
  while (next.getTime() <= doneAt.getTime() && guard++ < 1000) {
    next = step(next, task.recurrence, n, monthDay);
  }
  return next;
}

const UNIT: Record<Exclude<Recurrence, "none">, [string, string]> = {
  daily: ["dag", "dag"],
  weekly: ["uke", "uke"],
  monthly: ["måned", "måned"],
  yearly: ["år", "år"],
  after_done: ["dag", "dager"],
};

/** "Hver uke", "Hver 3. måned", "14 dager etter sist". */
export function describeRecurrence(recurrence: Recurrence, interval: number): string | null {
  if (recurrence === "none") return null;
  if (recurrence === "after_done") {
    if (interval % 7 === 0) return `${interval / 7} ${interval === 7 ? "uke" : "uker"} etter sist`;
    return `${interval} ${interval === 1 ? "dag" : "dager"} etter sist`;
  }
  const [unit] = UNIT[recurrence];
  return interval === 1 ? `Hver ${unit}` : `Hver ${interval}. ${unit}`;
}
