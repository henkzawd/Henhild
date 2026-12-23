"use client";

import { useCallback, useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import { showToast } from "./toast";

/**
 * useTransition for things people tap. Without network a saved change throws, and React would then swap the whole
 * page for an error page. Here the page stays as it is, onError puts back what was shown too early, and a short
 * message tells them to try again.
 */
export function useSafeTransition() {
  const [pending, startTransition] = useTransition();
  const start = useCallback((run: () => unknown, onError?: () => void) => {
    startTransition(async () => {
      try {
        await run();
      } catch (err) {
        unstable_rethrow(err); // redirects are also thrown, and must reach Next
        console.error(err);
        onError?.();
        showToast("Fikk ikke kontakt. Sjekk nettet og prøv igjen.");
      }
    });
  }, []);
  return [pending, start] as const;
}
