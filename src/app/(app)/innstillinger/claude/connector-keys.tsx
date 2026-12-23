"use client";

import { useState } from "react";
import { Check, Copy, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSafeTransition } from "@/components/safe-transition";
import { createApiToken, revokeApiToken } from "./actions";

type Key = { id: string; name: string; created_at: string; last_used_at: string | null };

const date = (iso: string) => new Date(iso).toLocaleDateString("nb-NO", { day: "numeric", month: "short", year: "numeric" });

export function ConnectorKeys({ keys }: { keys: Key[] }) {
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();

  return (
    <div className="space-y-4">
      {url ? (
        <div className="rounded-lg border border-accent bg-accent-soft/50 p-4">
          <p className="font-medium">Din private koblingsadresse</p>
          <p className="mt-1 text-muted-foreground">
            Kopier den nå. Den vises bare denne ene gangen, og den gir tilgang til familiens data, så ikke del den med andre.
          </p>
          <code className="mt-3 block break-all rounded-md bg-surface p-3 text-xs">{url}</code>
          <Button
            className="mt-3 w-full"
            onClick={async () => {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            }}
          >
            {copied ? <Check /> : <Copy />} {copied ? "Kopiert" : "Kopier adressen"}
          </Button>
          <ol className="mt-4 list-decimal space-y-1 pl-5">
            <li>Åpne claude.ai i nettleseren (helst på datamaskin) og gå til Customize → Connectors.</li>
            <li>Trykk «+ Add» og velg «Add custom connector».</li>
            <li>Skriv «3. skift» som navn, lim inn adressen og trykk «Continue».</li>
            <li>Under Authentication velger du «No sign in». Trykk «Continue» og så «Add».</li>
            <li>
              I en samtale: trykk «+» nederst til venstre → «Connectors», og slå på «3. skift». Spør for eksempel «hva står på
              handlelisten?».
            </li>
          </ol>
          <p className="mt-2 text-xs text-muted-foreground">
            Koblingen dukker også opp i Claude-appen på telefonen neste gang du logger inn. Menyvalgene i Claude kan endre seg litt.
          </p>
        </div>
      ) : (
        <Button
          className="w-full"
          disabled={busy}
          onClick={() =>
            start(async () => {
              const res = await createApiToken("Claude");
              if (!res.ok) return setError(res.error);
              setUrl(`${window.location.origin}/api/mcp/${res.token}`);
            })
          }
        >
          <KeyRound /> Lag koblingsadresse
        </Button>
      )}
      {error && <p className="text-danger">{error}</p>}

      {keys.length > 0 && (
        <div>
          <p className="mb-2 font-medium">Aktive koblinger</p>
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {keys.map((k) => (
              <li key={k.id} className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1">
                  <p>{k.name}</p>
                  <p className="text-xs text-muted-foreground">
                    Laget {date(k.created_at)} · {k.last_used_at ? `sist brukt ${date(k.last_used_at)}` : "ikke brukt ennå"}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-danger"
                  disabled={busy}
                  onClick={() => confirm("Slå av denne koblingen? Claude mister tilgangen.") && start(() => revokeApiToken(k.id))}
                >
                  Slå av
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
