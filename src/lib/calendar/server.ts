import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { addDays, formatDay, todayInOslo } from "@/lib/dates";
import { eventsFromIcs, isOnDay, type CalEvent } from "./parse";
import { decryptUrl, encryptUrl, isEncrypted } from "./secret";

/** owner is the calendar's name, or the person for plans told to the app itself (those have localId). */
export type HouseholdEvent = CalEvent & { owner: string; calendar: string; localId?: string };

/** A stored copy this fresh is used as it is. */
const FRESH = 10 * 60 * 1000;
/** An older copy is still shown at once, and renewed right after for the next visit. */
const USABLE = 3 * 60 * 60 * 1000;
/** For someone who is waiting for an answer ("quickly"), even an older one will do. */
const USABLE_QUICKLY = 3 * 24 * 60 * 60 * 1000;
/** Days around today that are kept, enough for every page. */
const KEEP_BACK = 40;
const KEEP_AHEAD = 120;

async function fetchIcs(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": "3skift-calendar", Accept: "text/calendar" },
    redirect: "follow",
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Kalenderen svarte ${res.status}`);
  const text = (await res.text()).slice(0, 5_000_000);
  if (!text.includes("BEGIN:VCALENDAR")) throw new Error("Adressen ga ikke en kalender");
  return text;
}

type Feed = {
  id: string;
  name: string;
  url: string;
  last_error: string | null;
  cache: { from_day: string; to_day: string; events: CalEvent[]; fetched_at: string } | null;
};

/** Reads the calendar at Google/Apple, and keeps the events for the next visits. Throws when it doesn't answer. */
async function renewFeed(admin: SupabaseClient, householdId: string, feed: Feed, fromDay: string, toDay: string): Promise<CalEvent[]> {
  try {
    let url: string;
    try {
      url = decryptUrl(feed.url);
    } catch {
      throw new Error("Kalenderen må legges inn på nytt");
    }
    // Addresses saved before encryption are encrypted the first time they are used.
    if (!isEncrypted(feed.url)) await admin.from("calendar_feeds").update({ url: encryptUrl(url) }).eq("id", feed.id);
    const today = todayInOslo();
    const from = [fromDay, addDays(today, -KEEP_BACK)].sort()[0];
    const to = [toDay, addDays(today, KEEP_AHEAD)].sort()[1];
    const events = eventsFromIcs(await fetchIcs(url), from, to);
    await admin
      .from("calendar_cache")
      .upsert({ feed_id: feed.id, household_id: householdId, from_day: from, to_day: to, events, fetched_at: new Date().toISOString() }, { onConflict: "feed_id" });
    if (feed.last_error) await admin.from("calendar_feeds").update({ last_error: null }).eq("id", feed.id);
    return events;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Ukjent feil";
    await admin.from("calendar_feeds").update({ last_error: message.slice(0, 200) }).eq("id", feed.id);
    throw err;
  }
}

/** The stored copy when it is fresh enough, otherwise the calendar itself, and the stored copy again if that fails. */
async function feedEvents(admin: SupabaseClient, householdId: string, feed: Feed, fromDay: string, toDay: string, quickly: boolean): Promise<CalEvent[]> {
  const kept = feed.cache && feed.cache.from_day <= fromDay && feed.cache.to_day >= toDay ? feed.cache : null;
  const age = kept ? Date.now() - Date.parse(kept.fetched_at) : Infinity;
  if (kept && age < FRESH) return kept.events;
  if (kept && age < (quickly ? USABLE_QUICKLY : USABLE)) {
    try {
      after(() => renewFeed(admin, householdId, feed, fromDay, toDay).catch(() => {}));
      return kept.events;
    } catch {
      // Not in a request: read it now instead.
    }
  }
  return renewFeed(admin, householdId, feed, fromDay, toDay).catch(() => kept?.events ?? []);
}

/** Everyone's calendar events in the household between two Oslo days (inclusive). */
export async function householdEvents(admin: SupabaseClient, householdId: string, fromDay: string, toDay: string, { quickly = false } = {}) {
  const [{ data: feeds }, { data: local }, { data: hidden }] = await Promise.all([
    admin.from("calendar_feeds").select("id, name, url, last_error, cache:calendar_cache(from_day, to_day, events, fetched_at)").eq("household_id", householdId),
    admin
      .from("calendar_local_events")
      .select("id, date, end_date, time, title, person:profiles!calendar_local_events_person_id_fkey(display_name)")
      .eq("household_id", householdId)
      .gte("date", addDays(fromDay, -30))
      .lte("date", toDay),
    admin.from("calendar_hidden_events").select("date, title").eq("household_id", householdId).gte("date", addDays(fromDay, -30)).lte("date", toDay),
  ]);
  const results = await Promise.all(
    ((feeds ?? []) as unknown as Feed[]).map(async (feed) =>
      (await feedEvents(admin, householdId, feed, fromDay, toDay, quickly))
        .filter((e) => e.endDate >= fromDay && e.startDate <= toDay)
        // Shown with each event: the calendar's own name ("Felleskalender", "Hen"), not who added it,
        // since a shared calendar isn't about the person who connected it.
        .map((e): HouseholdEvent => ({ ...e, owner: feed.name, calendar: feed.name })),
    ),
  );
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
