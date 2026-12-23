"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSafeTransition } from "@/components/safe-transition";
import { createIcsFeed } from "./actions";

const KINDS = [
  { kind: "middag" as const, label: "Middag", hint: "Ukesmenyen kl. 17, med lenke til oppskriften" },
  { kind: "oppgaver" as const, label: "Oppgaver", hint: "Oppgaver med tidspunkt" },
];

export function FeedLinks({ active }: { active: string[] }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();

  return (
    <div className="space-y-3">
      {KINDS.map(({ kind, label, hint }) => (
        <div key={kind} className="rounded-lg border border-border bg-surface p-4">
          <p className="font-medium">{label}</p>
          <p className="text-xs text-muted-foreground">
            {hint}
            {active.includes(kind) && !urls[kind] ? " · i bruk" : ""}
          </p>
          {urls[kind] ? (
            <>
              <code className="mt-3 block break-all rounded-md bg-muted p-3 text-xs">{urls[kind]}</code>
              <Button
                size="sm"
                className="mt-2 w-full"
                onClick={async () => {
                  await navigator.clipboard.writeText(urls[kind]);
                  setCopied(kind);
                }}
              >
                {copied === kind ? <Check /> : <Copy />} {copied === kind ? "Kopiert" : "Kopier adressen"}
              </Button>
              <p className="mt-2 text-xs text-muted-foreground">Vises bare nå. Den gir lesetilgang, så ikke del den med andre.</p>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="mt-3 w-full"
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const res = await createIcsFeed(kind);
                  if (res.ok) setUrls((u) => ({ ...u, [kind]: `${window.location.origin}/api/kalender/${res.token}` }));
                })
              }
            >
              {active.includes(kind) ? "Lag ny adresse (den gamle slutter å virke)" : "Lag kalenderadresse"}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
