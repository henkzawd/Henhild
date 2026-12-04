import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { CalendarFeeds } from "./calendar-feeds";
import { FeedLinks } from "./feed-links";
import { RemoveLocalButton, UnhideButton } from "./unhide-button";
import { formatDay, todayInOslo } from "@/lib/dates";

export const metadata: Metadata = { title: "Kalender" };

export default async function CalendarSettingsPage() {
  await requireProfile();
  const supabase = await createClient();
  const [{ data }, { data: own }] = await Promise.all([
    supabase.from("calendar_feeds").select("id, name, host, last_error").order("created_at"),
    supabase.from("ics_feeds").select("kind").is("revoked_at", null),
  ]);
  const [{ data: hidden }, { data: local }] = await Promise.all([
    supabase.from("calendar_hidden_events").select("id, date, title").gte("date", todayInOslo()).order("date"),
    supabase
      .from("calendar_local_events")
      .select("id, date, time, title, person:profiles!calendar_local_events_person_id_fkey(display_name)")
      .gte("date", todayInOslo())
      .order("date"),
  ]);
  const feeds = (data ?? []).map((f) => ({
    id: f.id as string,
    name: f.name as string,
    host: (f.host as string | null) ?? "",
    error: f.last_error as string | null,
  }));

  return (
    <>
      <PageHeader title="Kalender" />
      <div className="space-y-6 px-5 pb-10 text-sm">
        <p className="text-base text-muted-foreground">
          Koble til kalenderen din, så vises avtalene på «I dag», og ukesmenyen tar hensyn til kvelder der en av dere er borte.
          Appen leser bare, den endrer aldri noe i kalenderen.
        </p>
        <CalendarFeeds feeds={feeds} />
        <details className="rounded-lg border border-border bg-surface p-4">
          <summary className="cursor-pointer font-medium">Slik finner du adressen i Google Kalender</summary>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Gå til calendar.google.com på en datamaskin (det går ikke i mobilappen).</li>
            <li>Trykk tannhjulet øverst til høyre og velg «Innstillinger».</li>
            <li>Til venstre, under «Innstillinger for kalenderne mine», trykker du på kalenderen din.</li>
            <li>Bla ned til «Integrer kalender» og kopier «Hemmelig adresse i iCal-format».</li>
            <li>Lim den inn her. Den hemmelige adressen er som et passord, så ikke del den med andre.</li>
          </ol>
        </details>
        <details className="rounded-lg border border-border bg-surface p-4">
          <summary className="cursor-pointer font-medium">Slik finner du adressen på iPhone (iCloud)</summary>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Åpne Kalender-appen og trykk «Kalendere» nederst.</li>
            <li>Trykk på ⓘ ved siden av kalenderen du vil koble til.</li>
            <li>Slå på «Offentlig kalender» og trykk «Del lenke …» → «Kopier».</li>
            <li>Lim den inn her. Alle som har lenken kan se kalenderen, så ikke del den videre.</li>
          </ol>
        </details>
        <section className="space-y-3 pt-4">
          <h2 className="text-lg font-medium">Middag og oppgaver i kalenderen deres</h2>
          <p className="text-muted-foreground">
            Appen skriver aldri i kalenderne deres. I stedet kan hver av dere legge til «Middag» (og «Oppgaver») som en egen
            kalender med sin egen farge. Den oppdaterer seg selv når ukesmenyen endres.
          </p>
          <FeedLinks active={(own ?? []).map((f) => f.kind as string)} />
          <details className="rounded-lg border border-border bg-surface p-4">
            <summary className="cursor-pointer font-medium">Legg til i Google Kalender</summary>
            <ol className="mt-3 list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>Kopier adressen over, og åpne calendar.google.com på en datamaskin.</li>
              <li>Til venstre, ved «Andre kalendere», trykk «+» og velg «Fra nettadresse».</li>
              <li>Lim inn adressen og trykk «Legg til kalender».</li>
              <li>Pek på den nye kalenderen i listen, trykk de tre prikkene og velg en farge.</li>
            </ol>
            <p className="mt-2 text-xs text-muted-foreground">
              Google henter endringer selv, men det kan ta noen timer. Menyvalgene kan hete litt annerledes.
            </p>
          </details>
          <details className="rounded-lg border border-border bg-surface p-4">
            <summary className="cursor-pointer font-medium">Legg til på iPhone</summary>
            <ol className="mt-3 list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>Åpne Innstillinger → Kalender → Kontoer → Legg til konto → Annet.</li>
              <li>Velg «Legg til abonnert kalender», lim inn adressen og trykk «Neste» og «Arkiver».</li>
            </ol>
          </details>
        </section>
        <p className="text-xs text-muted-foreground">
          Outlook: Innstillinger → Kalender → Delte kalendere → «Publiser en kalender», og kopier ICS-lenken. Menyvalgene kan
          hete litt annerledes. Nye avtaler dukker opp i appen innen ca. en halvtime (Google kan bruke litt lenger tid).
        </p>
        {(local ?? []).length > 0 && (
          <section>
            <h2 className="text-lg font-medium">Planer lagt inn i appen</h2>
            <p className="mb-2 text-muted-foreground">Fra tekstboksen, f.eks. «jeg er på julebord fredag». Brukes når middager planlegges.</p>
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {(local ?? []).map((e) => (
                <li key={e.id as string} className="flex items-center justify-between gap-3 px-4 py-2">
                  <span>
                    {formatDay(e.date as string, { weekday: "short", day: "numeric", month: "short" })}
                    {e.time ? ` ${e.time}` : ""}: {e.title as string}
                    {(e.person as unknown as { display_name: string } | null)?.display_name
                      ? ` (${(e.person as unknown as { display_name: string }).display_name.split(" ")[0]})`
                      : ""}
                  </span>
                  <RemoveLocalButton id={e.id as string} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {(hidden ?? []).length > 0 && (
          <section>
            <h2 className="text-lg font-medium">Skjulte avtaler</h2>
            <p className="mb-2 text-muted-foreground">Fjernet fra appen via tekstboksen. De står fortsatt i kalenderen deres.</p>
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {(hidden ?? []).map((h) => (
                <li key={h.id as string} className="flex items-center justify-between gap-3 px-4 py-2">
                  <span>
                    {formatDay(h.date as string, { weekday: "short", day: "numeric", month: "short" })}: {h.title as string}
                  </span>
                  <UnhideButton id={h.id as string} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
