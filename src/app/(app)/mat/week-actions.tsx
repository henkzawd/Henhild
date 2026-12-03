"use client";

import { useTransition } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { approveMenu, removeMenuEntry } from "./actions";

export function WeekActions({ planId }: { planId: string }) {
  const [pending, start] = useTransition();
  return (
    <Button className="mt-3 w-full" disabled={pending} onClick={() => start(async () => void (await approveMenu(planId)))}>
      Godkjenn ukesmenyen
    </Button>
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
