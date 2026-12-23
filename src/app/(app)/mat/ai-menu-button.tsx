"use client";

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSafeTransition } from "@/components/safe-transition";
import { proposeMenuWithAi } from "./actions";

/** "Lag forslag med Claude" for one week, with an optional wish ("mer fisk", "vi har mye brokkoli"). */
export function AiMenuButton({ weekStart, replace }: { weekStart: string; replace: boolean }) {
  const [open, setOpen] = useState(false);
  const [wishes, setWishes] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useSafeTransition();

  if (!open) {
    return (
      <Button variant="accent" size="sm" className="mt-3 w-full" onClick={() => setOpen(true)}>
        <Sparkles /> {replace ? "Lag nytt forslag med Claude" : "Lag forslag med Claude"}
      </Button>
    );
  }
  return (
    <form
      className="mt-3 space-y-2 rounded-lg border border-border bg-surface p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setMessage(null);
        start(async () => {
          const res = await proposeMenuWithAi(weekStart, wishes);
          setMessage(res.ok ? { ok: true, text: res.message ?? "Ferdig." } : { ok: false, text: res.error });
          if (res.ok) setOpen(false);
        });
      }}
    >
      <Input placeholder="Ønsker? F.eks. «mer fisk» (valgfritt)" value={wishes} onChange={(e) => setWishes(e.target.value)} />
      <Button className="w-full" disabled={busy}>
        <Sparkles /> {busy ? "Claude tenker (inntil et minutt) …" : "Lag forslag"}
      </Button>
      {replace && !busy && <p className="text-xs text-muted-foreground">Erstatter forslaget som ligger der nå.</p>}
      {message && <p className={message.ok ? "text-sm text-muted-foreground" : "text-sm text-danger"}>{message.text}</p>}
    </form>
  );
}
