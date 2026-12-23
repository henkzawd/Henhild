"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Check, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { kroner, roundTen } from "@/lib/shopping/prices";
import { useSafeTransition } from "@/components/safe-transition";
import { markOrdered, undoOrdered } from "./week-actions";

const PROMPT =
  "Bruk koblingene 3. skift og Oda: hent handlelisten min fra 3. skift og legg varene i Oda-handlekurven. " +
  "Velg varer jeg har kjøpt før når det går, ellers vanlige, rimelige varianter. Hopp over valgfrie varer og varer vi kjøper i egen butikk. " +
  "Ikke spør underveis, velg det som ligner mest på det vi pleier. " +
  "Når kurven er klar, lagrer du den med lagre_oda_kurv i 3. skift. " +
  "Svar kort til slutt: lenken til handlekurven, summen, hva du ikke fant, valg jeg bør se over, og hva som snart er tomt.";

/** Remembers on this phone that "Bestill på Oda" was tapped, for the rest of the day. */
const KEY = "3skift-oda-startet";
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
function setStarted(on: boolean) {
  try {
    if (on) localStorage.setItem(KEY, String(Date.now()));
    else localStorage.removeItem(KEY);
  } catch {
    // Private browsing: the "Bestilt"-button is still one tap away.
  }
  listeners.forEach((fn) => fn());
}
const readStarted = () => {
  try {
    return Date.now() - Number(localStorage.getItem(KEY) ?? 0) < 18 * 3_600_000;
  } catch {
    return false;
  }
};

function openClaude() {
  navigator.clipboard?.writeText(PROMPT).catch(() => {});
  window.open(`https://claude.ai/new?q=${encodeURIComponent(PROMPT)}`, "_blank", "noopener");
  setStarted(true);
}

export type OrderInfo = { cart: { total: number; notFound: string[] } | null; last: { id: string; total: number } | null };

/**
 * The last steps of the week's shop. Oda has an official Claude connector that can fill the cart (not pay), so this
 * opens Claude with the request ready. Back in the app, one tap on «Bestilt» empties the list and saves the sum.
 */
export function OrderBar({
  estimate,
  count,
  order,
  beforeOrder,
  onChanged,
}: {
  estimate: number;
  count: number;
  order: OrderInfo;
  /** Sends changes still waiting on the phone. */
  beforeOrder: () => Promise<void>;
  onChanged: () => void;
}) {
  const router = useRouter();
  const started = useSyncExternalStore(subscribe, readStarted, () => false);
  const [typed, setTyped] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();
  const waiting = started || !!order.cart;

  // Back from Oda: the cart Claude filled (and its real sum) may be in place now.
  useEffect(() => {
    if (!started) return;
    const onVisible = () => document.visibilityState === "visible" && router.refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [started, router]);

  // Nothing to order, or just ordered: OrderDone says what happened.
  if (count === 0 || (order.last && !waiting)) return null;

  const suggested = order.cart ? Math.round(order.cart.total) : roundTen(estimate);
  return (
    <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+4rem)] z-20 mt-6 border-t border-border bg-background/95 px-5 py-3 backdrop-blur">
      {!waiting ? (
        <>
          <Button className="w-full" onClick={openClaude}>
            <ExternalLink /> Bestill på Oda
          </Button>
          <button type="button" className="mx-auto mt-1 block px-3 py-1 text-xs text-muted-foreground underline" onClick={() => setStarted(true)}>
            Har dere alt bestilt?
          </button>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <label className="flex h-12 w-32 shrink-0 items-center gap-1 rounded-md border border-border bg-surface px-3">
              <span className="sr-only">Summen på Oda</span>
              <input
                inputMode="numeric"
                className="w-full min-w-0 bg-transparent text-right text-base tabular-nums focus:outline-none"
                value={typed ?? (suggested ? String(suggested) : "")}
                onChange={(e) => setTyped(e.target.value.replace(/[^\d]/g, "").slice(0, 5))}
              />
              <span className="text-sm text-muted-foreground">kr</span>
            </label>
            <Button
              className="flex-1"
              disabled={busy}
              onClick={() =>
                start(async () => {
                  setMessage(null);
                  await beforeOrder();
                  const res = await markOrdered(typed ? Number(typed) : order.cart ? order.cart.total : null);
                  if (!res.ok) {
                      setMessage(res.error);
                      return onChanged();
                    }
                  setTyped(null);
                  setStarted(false);
                  onChanged();
                })
              }
            >
              <Check /> {busy ? "Lagrer …" : "Bestilt"}
            </Button>
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {order.cart ? "Summen fra Oda-kurven." : "Anslått sum. Rett den hvis dere vil."} Trykk når dere har betalt.{" "}
            <button type="button" className="underline" onClick={openClaude}>
              Åpne Claude på nytt
            </button>
            {!order.cart && (
              <>
                {" · "}
                <button type="button" className="underline" onClick={() => setStarted(false)}>
                  Avbryt
                </button>
              </>
            )}
          </p>
          {order.cart && order.cart.notFound.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">Fantes ikke på Oda, blir stående: {order.cart.notFound.join(", ")}.</p>
          )}
        </>
      )}
      {message && (
        <p role="status" className="mt-1 text-sm text-danger">
          {message}
        </p>
      )}
    </div>
  );
}

/** Right after «Bestilt»: what was saved, and a way back. */
export function OrderDone({ order, left, onChanged }: { order: { id: string; total: number }; left: number; onChanged: () => void }) {
  const started = useSyncExternalStore(subscribe, readStarted, () => false);
  const [failed, setFailed] = useState(false);
  const [busy, start] = useSafeTransition();
  return (
    <div className="mx-5 mb-3 rounded-lg border border-border bg-accent-soft p-4 text-sm" role="status">
      <div className="flex items-start justify-between gap-3">
        <p>
          <span className="block font-medium">Bestilt for {kroner(order.total)}</span>
          {left ? "Det som ikke ble bestilt, står igjen på lista." : "Lista er tom og klar for neste uke."}
        </p>
        <button
          type="button"
          className="shrink-0 py-1 underline"
          disabled={busy}
          onClick={() =>
            start(async () => {
              const res = await undoOrdered(order.id);
              setFailed(!res.ok);
              if (res.ok) setStarted(true);
              onChanged();
            })
          }
        >
          {busy ? "Angrer …" : "Angre"}
        </button>
      </div>
      {left > 0 && !started && (
        <button type="button" className="mt-1 py-1 text-muted-foreground underline" onClick={openClaude}>
          Bestill resten på Oda også
        </button>
      )}
      {failed && <p className="mt-1 text-danger">Kunne ikke angre.</p>}
    </div>
  );
}

export function OdaHelp() {
  return (
    <details className="mx-5 mt-6 text-sm">
      <summary className="cursor-pointer text-muted-foreground">Første gang: koble Oda til Claude</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>Åpne Claude (appen eller claude.ai) og gå til «Customize» → «Connectors».</li>
        <li>Trykk «+», velg «Add custom connector», og lim inn adressen https://oda.com/mcp</li>
        <li>Logg inn med Oda-kontoen din når Claude ber om det.</li>
        <li>Claude fyller handlekurven. Du sjekker og betaler selv på oda.com.</li>
      </ol>
      <p className="mt-2 text-muted-foreground">Er feltet tomt når Claude åpnes? Beskjeden er kopiert, så lim den inn.</p>
    </details>
  );
}
