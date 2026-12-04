"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";

const PROMPT =
  "Bruk koblingene 3. skift og Oda: hent handlelisten min fra 3. skift og legg varene i Oda-handlekurven. " +
  "Velg varer jeg har kjøpt før når det går, ellers vanlige, rimelige varianter. Hopp over valgfrie varer og varer vi kjøper i egen butikk, " +
  "spør om det som snart er tomt skal med, og spør meg hvis du er usikker. " +
  "Gi meg lenken til handlekurven til slutt, og si hvilke varer du ikke fant.";

/**
 * Oda has an official Claude connector that can fill the cart (not pay). This opens Claude with the
 * request ready, and copies it too in case the app doesn't fill it in.
 */
export function OdaButton() {
  const [copied, setCopied] = useState(false);
  return (
    <section className="mx-5 mt-6 rounded-lg border border-border bg-surface p-4 text-sm">
      <Button
        variant="outline"
        size="sm"
        className="w-full"
        onClick={() => {
          navigator.clipboard?.writeText(PROMPT).then(() => setCopied(true), () => {});
          window.open(`https://claude.ai/new?q=${encodeURIComponent(PROMPT)}`, "_blank", "noopener");
        }}
      >
        <ExternalLink /> Bestill på Oda med Claude
      </Button>
      {copied && <p className="mt-2 text-muted-foreground">Beskjeden er også kopiert. Lim den inn i Claude hvis feltet er tomt.</p>}
      <details className="mt-2">
        <summary className="cursor-pointer text-muted-foreground">Første gang: koble Oda til Claude</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>Åpne Claude (appen eller claude.ai) og gå til «Customize» → «Connectors».</li>
          <li>Trykk «+», velg «Add custom connector», og lim inn adressen https://oda.com/mcp</li>
          <li>Logg inn med Oda-kontoen din når Claude ber om det.</li>
          <li>Claude fyller handlekurven. Du sjekker og betaler selv på oda.com.</li>
        </ol>
      </details>
    </section>
  );
}
