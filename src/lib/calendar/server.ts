import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatDay } from "@/lib/dates";
import { eventsFromIcs, isOnDay, type CalEvent } from "./parse";
import { decryptUrl, encryptUrl, isEncrypted } from "./secret";

/** owner is the calendar's name, or the person for plans told to the app itself (those have localId). */
export type HouseholdEvent = CalEvent & { owner: string; calendar: string; localId?: string };

// Short-lived cache per server instance, so opening the app twice doesn't fetch every calendar twice.
const cache = new Map<string, { at: number; text: string }>();
const TTL = 10 * 60 * 1000;

async function fetchIcs(url: string): Promise<string> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL) return hit.text;
  const res = await fetch(url, {
    headers: { "User-Agent": "3skift-calendar", Accept: "text/calendar" },
    redirect: "follow",
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Kalenderen svarte ${res.status}`);
  const text = (await res.text()).slice(0, 5_000_000);
  if (!text.includes("BEGIN:VCALENDAR")) throw new Error("Adressen ga ikke en kalender");
  cache.set(url, { at: Date.now(), text });
  return text;
}

/** Everyone's calendar events in the household between two Oslo days (inclusive). */
export async function householdEvents(admin: SupabaseClient, householdId: string, fromDay: string, toDay: string) {
  const { data: feeds } = await admin
    .from("calendar_feeds")
    .select("id, name, url, last_error")
    .eq("household_id", householdId);
  const results = await Promise.all(
    (feeds ?? []).map(async (feed) => {
      // Shown with each event: the calendar's own name ("Felleskalender", "Hen"), not who added it,
      // since a shared calendar isn't about the person who connected it.
      const owner = feed.name as string;
      try {
        let url: string;
        try {
          url = decryptUrl(feed.url as string);
        } catch {
          throw new Error("Kalenderen må legges inn på nytt");
        }
        // Addresses saved before encryption are encrypted the first time they are used.
        if (!isEncrypted(feed.url as string)) await admin.from("calendar_feeds").update({ url: encryptUrl(url) }).eq("id", feed.id);
        const events = eventsFromIcs(await fetchIcs(url), fromDay, toDay);
        if (feed.last_error) await admin.from("calendar_feeds").update({ last_error: null }).eq("id", feed.id);
        return events.map((e): HouseholdEvent => ({ ...e, owner, calendar: feed.name as string }));
      } catch (err) {
        const message = err instanceof Error ? err.message : "Ukjent feil";
        await admin.from("calendar_feeds").update({ last_error: message.slice(0, 200) }).eq("id", feed.id);
        return [];
      }
    }),
  );
  const { data: local } = await admin
    .from("calendar_local_events")
    .select("id, date, end_date, time, title, person:profiles!calendar_local_events_person_id_fkey(display_name)")
    .eq("household_id", householdId)
    .gte("date", addDays(fromDay, -30))
    .lte("date", toDay);
  const localEvents: HouseholdEvent[] = (local ?? [])
    .map((e) => ({
      title: e.title as string,
      startDate: e.date as string,
      endDate: (e.end_date as string | null) ?? (e.date as string),
      time: (e.time as string | null) ?? null,
      endTime: null,
      location: null,
      owner: ((e.person as unknown as { display_name: string } | null)?.display_name ?? "").split(" ")[0],
      calendar: "Appen",
      localId: e.id as string,
    }))
    .filter((e) => e.endDate >= fromDay);
  const { data: hidden } = await admin
    .from("calendar_hidden_events")
    .select("date, title")
    .eq("household_id", householdId)
    .gte("date", addDays(fromDay, -30))
    .lte("date", toDay);
  const isHidden = (e: CalEvent) =>
    (hidden ?? []).some((h) => (h.title as string).toLowerCase() === e.title.toLowerCase() && isOnDay(e, h.date as string));
  return [...results.flat(), ...localEvents]
    .filter((e) => !isHidden(e))
    .sort((a, b) => (a.startDate + (a.time ?? "")).localeCompare(b.startDate + (b.time ?? "")));
}

/**
 * Evening plans for the menu week, as short lines for Claude: timed events from 15:00 and all-day
 * events (e.g. "lørdag 2026-12-12 19:00 Julebord (Henrik)").
 */
export async function eveningEvents(admin: SupabaseClient, householdId: string, weekStart: string): Promise<string[]> {
  const events = await householdEvents(admin, householdId, weekStart, addDays(weekStart, 6));
  return events
    .filter((e) => e.time === null || e.time >= "15:00" || e.endDate > e.startDate)
    .map((e) => {
      const when = e.time ? `${e.time}${e.endTime ? `–${e.endTime}` : ""}` : "hele dagen";
      const span = e.endDate > e.startDate ? ` til ${e.endDate}` : "";
      return `${formatDay(e.startDate, { weekday: "long" })} ${e.startDate}${span} ${when}: ${e.title}${e.owner ? ` (${e.owner})` : ""}`;
    });
}
