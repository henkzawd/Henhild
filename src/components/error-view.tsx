"use client";

import { useEffect } from "react";
import { CloudOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

/** When a page can't be shown. */
export function ErrorView({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <div className="flex min-h-[70dvh] flex-col items-center justify-center">
      <EmptyState icon={<CloudOff />} title="Fikk ikke hentet siden">
        Sjekk nettet og prøv igjen. Ingenting er blitt borte.
      </EmptyState>
      <Button onClick={() => retry()}>Prøv igjen</Button>
    </div>
  );
}
