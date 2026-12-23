"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { normalizeIcsUrl, eventsFromIcs } from "@/lib/calendar/parse";
import { todayInOslo, addDays } from "@/lib/dates";
import { hashToken, newToken } from "@/lib/mcp/server";
import { encryptUrl } from "@/lib/calendar/secret";

export type CalendarResult = { ok: true; message: string } | { ok: false; error: string };

/** Saves a calendar after checking that the address really gives a calendar. */
export async function addCalendar(name: string, rawUrl: string): Promise<CalendarResult> {
  await requireProfile();
  const url = normalizeIcsUrl(rawUrl);
  if (!url) return { ok: false, error: "Det ser ikke ut som en kalenderadresse. Den skal starte med https:// eller webcal://." };

  let count = 0;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), cache: "no-store", headers: { Accept: "text/calendar" } });
    if (!res.ok) return { ok: false, error: `Kalenderen svarte ikke (${res.status}). Sjekk at hele adressen er med.` };
    const text = await res.text();
    if (!text.includes("BEGIN:VCALENDAR")) return { ok: false, error: "Adressen ga ikke en kalender. Bruk den hemmelige adressen i iCal-format." };
    const today = todayInOslo();
    count = eventsFromIcs(text, today, addDays(today, 13)).length;
  } catch {
    return { ok: false, error: "Fikk ikke hentet kalenderen. Sjekk adressen og prøv igjen." };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("calendar_feeds").insert({ name: name.trim() || "Kalender", url: encryptUrl(url), host: new URL(url).hostname });
  if (error) return { ok: false, error: "Kunne ikke lagre kalenderen." };
  revalidatePath("/innstillinger/kalender");
  revalidatePath("/");
  return { ok: true, message: `Kalenderen er koblet til. Fant ${count} avtaler de neste to ukene.` };
}

export async function removeCalendar(id: string) {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("calendar_feeds").delete().eq("id", id));
  revalidatePath("/innstillinger/kalender");
  revalidatePath("/");
}

/** A private address for the Middag or Oppgaver calendar. Shown once; an older one for the same kind stops working. */
export async function createIcsFeed(kind: "middag" | "oppgaver") {
  const profile = await requireProfile();
  const supabase = await createClient();
  must(await supabase
    .from("ics_feeds")
    .update({ revoked_at: new Date().toISOString() })
    .eq("user_id", profile.id)
    .eq("kind", kind)
    .is("revoked_at", null));
  const token = newToken().replace(/^3sk_/, "3kal_");
  const { error } = await supabase.from("ics_feeds").insert({ kind, token_hash: hashToken(token) });
  if (error) return { ok: false as const, error: "Kunne ikke lage adressen." };
  revalidatePath("/innstillinger/kalender");
  return { ok: true as const, token };
}

/** Shows an event again that was hidden through the quick-add box. */
export async function unhideEvent(id: string) {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("calendar_hidden_events").delete().eq("id", id));
  revalidatePath("/innstillinger/kalender");
  revalidatePath("/");
}

export async function renameCalendar(id: string, name: string): Promise<CalendarResult> {
  await requireProfile();
  const clean = name.trim().slice(0, 60);
  if (!clean) return { ok: false, error: "Skriv et navn." };
  const supabase = await createClient();
  const { error } = await supabase.from("calendar_feeds").update({ name: clean }).eq("id", id);
  if (error) return { ok: false, error: "Kunne ikke endre navnet." };
  revalidatePath("/innstillinger/kalender");
  revalidatePath("/");
  return { ok: true, message: "Navnet er endret." };
}

export async function removeLocalEvent(id: string) {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("calendar_local_events").delete().eq("id", id));
  revalidatePath("/innstillinger/kalender");
  revalidatePath("/");
}
