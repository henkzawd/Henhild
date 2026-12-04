import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { ConnectorKeys } from "./connector-keys";
import { AiBudget } from "./ai-budget";
import { createAdminClient } from "@/lib/supabase/admin";
import { aiBudget } from "@/lib/ai/run";
import { hasAnthropicKey } from "@/lib/ai/config";

export const metadata: Metadata = { title: "Koble til Claude" };

// What the family can ask Claude (in the Claude app, with the connector), with examples of what to say.
const CAN_DO: { area: string; examples: string[] }[] = [
  {
    area: "Ukesmeny",
    examples: [
      "«Lag ukesmeny for neste uke»",
      "«Bytt fredag til pizza» eller «noe raskere på onsdag»",
      "«Bytt middag tirsdag og torsdag»",
      "«Vi har rester av lasagne, ta det i morgen»",
      "«Fjern middagen lørdag»",
      "«Godkjenn menyen»: da lages handlelisten",
    ],
  },
  {
    area: "Handleliste og Oda",
    examples: [
      "«Legg melk, bleier og 2 avokado på handlelisten»",
      "«Vi har egg, fjern dem» eller «bytt melk med havremelk»",
      "«Hva står på handlelisten?»",
      "«Bestill handlelisten på Oda» (med Oda-koblingen på): varer som kjøpes på bakeriet o.l. hoppes over",
      "«Hva er snart tomt?»",
    ],
  },
  {
    area: "Oppgaver",
    examples: [
      "«Minn meg på å ringe forsikringen torsdag kl. 9»",
      "«Støvsuging hver lørdag, bytt på»",
      "«Flytt støvsugingen til søndag» eller «slett oppgaven om forsikringen»",
      "«Hva må gjøres i dag?» og «støvsugingen er gjort»",
    ],
  },
  {
    area: "Kalender og fravær",
    examples: [
      "«Hva skjer neste uke?»",
      "«Henrik er på julebord fredag»: Claude spør om middagen skal bli enklere",
      "«D&D er avlyst»: skjules i appen, selve kalenderen endres ikke",
    ],
  },
  {
    area: "Ønsker, priser og abonnementer",
    examples: [
      "«Legg robotstøvsuger på ønskelisten, vi trenger den innen jul»",
      "«Robotstøvsugeren koster 3 990 hos Elkjøp»",
      "«Hvilke abonnementer har vi?» eller «legg til Netflix, 149 kr i måneden»",
    ],
  },
];

export default async function ClaudePage() {
  const profile = await requireProfile();
  const budget = await aiBudget(createAdminClient(), profile.household_id);
  const supabase = await createClient();
  const { data } = await supabase
    .from("api_tokens")
    .select("id, name, created_at, last_used_at")
    .is("revoked_at", null)
    .order("created_at", { ascending: false });

  return (
    <>
      <PageHeader title="Koble til Claude" />
      <div className="space-y-6 px-5 pb-10 text-sm">
        <p className="text-base text-muted-foreground">
          Med koblingen kan Claude lese og endre handlelisten, oppgavene og ukesmenyen for dere, for eksempel
          «legg melk og bleier på handlelisten» eller «lag ukesmeny for neste uke». Alt Claude gjør, merkes med «Claude».
        </p>
        <ConnectorKeys keys={data ?? []} />
        <AiBudget spent={budget.spent} budget={budget.budget} hasKey={hasAnthropicKey()} />
        <details className="rounded-lg border border-border bg-surface p-4">
          <summary className="cursor-pointer font-medium">Hva Claude kan gjøre</summary>
          <p className="mt-2 text-muted-foreground">Eksempler på hva dere kan si til Claude når 3. skift er koblet til:</p>
          {CAN_DO.map((g) => (
            <div key={g.area} className="mt-4">
              <p className="font-medium">{g.area}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                {g.examples.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      </div>
    </>
  );
}
