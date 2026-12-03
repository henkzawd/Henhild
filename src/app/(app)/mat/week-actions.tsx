"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { approveMenu, removeMenuEntry } from "./actions";
import { addMenuToShoppingList } from "../handleliste/actions";

export function WeekActions({ planId, status }: { planId: string; status: "draft" | "approved" | "shopped" }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const run = (action: () => Promise<{ ok: boolean; message?: string; error?: string }>) =>
    start(async () => {
      const res = await action();
      setMessage(res.ok ? (res.message ?? null) : (res.error ?? null));
    });
  return (
    <div className="mt-3">
      {status === "draft" ? (
        <Button className="w-full" disabled={pending} onClick={() => run(() => approveMenu(planId))}>
          Godkjenn og lag handleliste
        </Button>
      ) : (
        <Button variant="outline" className="w-full" disabled={pending} onClick={() => run(() => addMenuToShoppingList(planId))}>
          Oppdater handlelisten fra menyen
        </Button>
      )}
      {message && (
        <p role="status" className="mt-2 text-sm">
          {message}{" "}
          <Link href="/handleliste" className="underline">
            Åpne handlelisten
          </Link>
        </p>
      )}
    </div>
  );
}

export function RemoveEntryButton({ entryId }: { entryId: string }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      aria-label="Fjern fra menyen"
      disabled={pending}
      onClick={() => start(async () => void (await removeMenuEntry(entryId)))}
      className="flex size-9 items-center justify-center rounded-full text-muted-foreground active:bg-muted"
    >
      <X className="size-4" />
    </button>
  );
}
