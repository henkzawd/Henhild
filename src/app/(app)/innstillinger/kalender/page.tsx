import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { CalendarFeeds } from "./calendar-feeds";

export const metadata: Metadata = { title: "Kalender" };

export default async function CalendarSettingsPage() {
  await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("calendar_feeds").select("id, name, url, last_error").order("created_at");
  const feeds = (data ?? []).map((f) => ({
    id: f.id as string,
    name: f.name as string,
    host: new URL(f.url as string).hostname,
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
        <p className="text-xs text-muted-foreground">
          Outlook: Innstillinger → Kalender → Delte kalendere → «Publiser en kalender», og kopier ICS-lenken. Menyvalgene kan
          hete litt annerledes. Nye avtaler dukker opp i appen innen ca. en halvtime (Google kan bruke litt lenger tid).
        </p>
      </div>
    </>
  );
}
