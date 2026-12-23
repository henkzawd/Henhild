"use client";

import { useState } from "react";
import { removePushSubscription } from "@/app/(app)/innstillinger/push-actions";
import { forgetShopping, loadQueue } from "@/lib/shopping/offline";
import { showToast } from "./toast";

/** Leaves nothing private on the phone: no reminders, no kept pages and no shopping list. */
async function cleanUp(signedIn: boolean) {
  forgetShopping();
  if ("caches" in window) {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("pages-")).map((k) => caches.delete(k)));
  }
  const reg = await navigator.serviceWorker?.getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (!sub) return;
  // Either one is enough to stop the notifications.
  await Promise.allSettled([sub.unsubscribe(), signedIn ? removePushSubscription(sub.endpoint) : null]);
}

export function LogoutButton({ children, className, signedIn = true }: { children: React.ReactNode; className?: string; signedIn?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <form
      action="/auth/logg-ut"
      method="post"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        if (!navigator.onLine) return showToast("Du må ha nett for å logge ut.");
        const unsent = loadQueue().length;
        if (unsent && !confirm("Noen endringer på handlelisten er ikke sendt ennå. De blir borte hvis du logger ut nå. Logge ut likevel?")) return;
        setBusy(true);
        // Never let a slow phone keep them signed in.
        await Promise.race([cleanUp(signedIn).catch(() => {}), new Promise((done) => setTimeout(done, 4000))]);
        form.submit();
      }}
    >
      <button className={className} disabled={busy}>
        {children}
      </button>
    </form>
  );
}
