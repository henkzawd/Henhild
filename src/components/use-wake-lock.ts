"use client";

import { useEffect } from "react";

/** Keeps the phone screen on while cooking or shopping, where the browser supports it. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let over = false;
    const take = () =>
      navigator.wakeLock
        .request("screen")
        .then((l) => {
          if (over) return void l.release().catch(() => {});
          lock = l;
        })
        .catch(() => {});
    take();
    // The lock is dropped when the app is hidden; take it again when it comes back.
    const onVisible = () => document.visibilityState === "visible" && take();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      over = true;
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release().catch(() => {});
    };
  }, [active]);
}
