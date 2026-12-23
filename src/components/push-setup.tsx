"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BellOff, BellRing, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  getPushPublicKey,
  removePushSubscription,
  savePushSubscription,
  sendTestPush,
} from "@/app/(app)/innstillinger/push-actions";
import { useSafeTransition } from "@/components/safe-transition";

type State = "loading" | "unsupported" | "ios-browser" | "off" | "denied" | "on";

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function detect(): Promise<State> {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (ios && !standalone) return "ios-browser";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

/** Turns push reminders on for this phone, with step-by-step help for iPhone. */
export function PushSetup({ compact = false }: { compact?: boolean }) {
  const [state, setState] = useState<State>("loading");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();

  useEffect(() => {
    void detect().then(setState);
  }, []);

  function enable() {
    start(async () => {
      setMessage(null);
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "denied" : "off");
        return;
      }
      const key = await getPushPublicKey();
      if (!key) {
        setMessage("Varsler er ikke klare på serveren ennå. Si fra til Claude.");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) }));
      const res = await savePushSubscription(sub.toJSON(), navigator.userAgent);
      if (!res.ok) {
        setMessage(res.error);
        return;
      }
      setState("on");
      setMessage("Varsler er på for denne telefonen.");
    });
  }

  function disable() {
    start(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await removePushSubscription(sub.endpoint);
        await sub.unsubscribe();
      }
      setState("off");
      setMessage("Varsler er slått av for denne telefonen.");
    });
  }

  if (state === "loading") return null;
  if (compact && state === "on") return null;

  return (
    <div className="rounded-lg border border-border bg-surface p-4 text-sm">
      {state === "on" && (
        <>
          <p className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="size-5 text-success" /> Varsler er på for denne telefonen
          </p>
          <div className="mt-3 flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const res = await sendTestPush();
                  setMessage(res.ok ? res.message : res.error);
                })
              }
            >
              Send testvarsel
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={disable}>
              <BellOff /> Slå av
            </Button>
          </div>
        </>
      )}

      {state === "off" && (
        <>
          <p className="font-medium">Få påminnelser på telefonen</p>
          <p className="mt-1 text-muted-foreground">
            Du får varsel når en oppgave skal gjøres, og kan trykke «Gjort» eller «Utsett» rett fra varselet.
          </p>
          <Button className="mt-3 w-full" disabled={busy} onClick={enable}>
            <BellRing /> Slå på varsler
          </Button>
          <p className="mt-2 text-muted-foreground">Telefonen spør om lov. Velg «Tillat».</p>
        </>
      )}

      {state === "ios-browser" && (
        <>
          <p className="font-medium">Varsler på iPhone: tre steg</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>
              Legg appen på Hjem-skjermen (
              <Link href="/kom-i-gang" className="underline">
                slik gjør du det
              </Link>
              ).
            </li>
            <li>Lukk Safari og åpne 3. skift fra Hjem-skjermen.</li>
            <li>Gå til Mer → Innstillinger og trykk «Slå på varsler», og velg «Tillat».</li>
          </ol>
          <p className="mt-2 text-muted-foreground">
            iPhone sender bare varsler fra apper som ligger på Hjem-skjermen.
          </p>
        </>
      )}

      {state === "denied" && (
        <>
          <p className="font-medium">Varsler er blokkert på denne telefonen</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
            <li>iPhone: Innstillinger → Varslinger → 3. skift → slå på «Tillat varslinger».</li>
            <li>Android: hold fingeren på app-ikonet → Appinfo → Varsler → slå på.</li>
          </ul>
          <p className="mt-2 text-muted-foreground">Kom tilbake hit etterpå og trykk «Slå på varsler».</p>
        </>
      )}

      {state === "unsupported" && (
        <p className="text-muted-foreground">Denne nettleseren kan ikke vise varsler. Bruk Safari på iPhone eller Chrome på Android.</p>
      )}

      {message && (
        <p role="status" className="mt-3">
          {message}
        </p>
      )}
    </div>
  );
}
