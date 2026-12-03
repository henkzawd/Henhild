import { expandRecurringEvent, sync, type VEvent } from "node-ical";
import { osloParts } from "@/lib/tasks/recurrence";
import { addDays } from "@/lib/dates";
import { isSafePublicUrl } from "@/lib/recipes/import";

export type CalEvent = {
  title: string;
  /** First and last Oslo day (YYYY-MM-DD) the event covers. */
  startDate: string;
  endDate: string;
  /** "18:30" for timed events, null for all-day. */
  time: string | null;
  endTime: string | null;
  location: string | null;
};

/** Accepts the secret address from Google/Apple/Outlook (webcal:// or https://). */
export function normalizeIcsUrl(raw: string): string | null {
  const url = raw.trim().replace(/^webcals?:\/\//i, "https://");
  if (!/^https:\/\//i.test(url) || !isSafePublicUrl(url)) return null;
  return url;
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "val" in value) return String((value as { val: unknown }).val);
  return "";
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A date-only value is local midnight in node-ical, so read it with local getters. */
function localDay(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function osloDayAndTime(d: Date) {
  const p = osloParts(d);
  return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}

/** Events between two Oslo days (inclusive), recurring events expanded. */
export function eventsFromIcs(ics: string, fromDay: string, toDay: string): CalEvent[] {
  const data = sync.parseICS(ics);
  // Wide UTC window so every Oslo day in the range is covered; trimmed by day below.
  const from = new Date(`${addDays(fromDay, -1)}T00:00:00Z`);
  const to = new Date(`${addDays(toDay, 2)}T00:00:00Z`);
  const out: CalEvent[] = [];

  for (const item of Object.values(data)) {
    if (!item || item.type !== "VEVENT") continue;
    const event = item as VEvent;
    if (event.recurrenceid) continue; // Changed single occurrences are handled through their series.
    let instances;
    try {
      instances = expandRecurringEvent(event, { from, to, expandOngoing: true });
    } catch {
      continue;
    }
    for (const inst of instances) {
      if (inst.event.status === "CANCELLED") continue;
      const title = text(inst.summary || inst.event.summary).trim() || "(uten tittel)";
      const location = text(inst.event.location).trim() || null;
      let ev: CalEvent;
      if (inst.isFullDay) {
        const start = localDay(inst.start);
        // The end of an all-day event is the day after it ends.
        const endExclusive = inst.end ? localDay(inst.end) : addDays(start, 1);
        ev = { title, startDate: start, endDate: endExclusive > start ? addDays(endExclusive, -1) : start, time: null, endTime: null, location };
      } else {
        const s = osloDayAndTime(inst.start);
        const e = inst.end ? osloDayAndTime(inst.end) : null;
        const endDate = e ? (e.time === "00:00" && e.day > s.day ? addDays(e.day, -1) : e.day) : s.day;
        ev = { title, startDate: s.day, endDate, time: s.time, endTime: e?.time ?? null, location };
      }
      if (ev.endDate < fromDay || ev.startDate > toDay) continue;
      out.push(ev);
    }
  }
  return out.sort((a, b) => (a.startDate + (a.time ?? "")).localeCompare(b.startDate + (b.time ?? "")));
}

/** Whether an event is on a given day. */
export function isOnDay(ev: CalEvent, day: string) {
  return ev.startDate <= day && day <= ev.endDate;
}
