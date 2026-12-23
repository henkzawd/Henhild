"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { kroner, monthGoal } from "@/lib/shopping/prices";
import { useSafeTransition } from "@/components/safe-transition";
import { saveFoodSettings } from "./actions";

/** The week's goal for the shopping, and anything the menu has to take into account. */
export function FoodSettingsForm({ weekGoal, diet }: { weekGoal: number; diet: string }) {
  const [goal, setGoal] = useState(String(weekGoal));
  const [text, setText] = useState(diet);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useSafeTransition();
  const changed = Number(goal) !== weekGoal || text.trim() !== diet;
  return (
    <form
      className="space-y-4 rounded-lg border border-border bg-surface p-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await saveFoodSettings(Number(goal), text);
          setMessage(res.ok ? { ok: true, text: "Lagret." } : { ok: false, text: res.error });
        });
      }}
    >
      <label className="block">
        <span className="font-medium">Ukesmål for mat</span>
        <span className="mt-2 flex items-center gap-2">
          <Input inputMode="numeric" className="w-28 text-right" value={goal} onChange={(e) => setGoal(e.target.value.replace(/\D/g, "").slice(0, 5))} />
          <span>kr{Number(goal) > 0 ? `, ca. ${kroner(monthGoal(Number(goal)))} i måneden` : ""}</span>
        </span>
        <span className="mt-1 block text-xs text-muted-foreground">Bare veiledende. Dere kan alltid bestille for mer.</span>
      </label>
      <label className="block">
        <span className="font-medium">Kosthold</span>
        <textarea
          rows={2}
          maxLength={500}
          placeholder="Allergier og ting dere ikke spiser, f.eks. «ingen nøtter»"
          className="mt-2 w-full rounded-md border border-border bg-background px-4 py-3 text-base placeholder:text-muted-foreground focus:border-accent focus:outline-none"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <span className="block text-xs text-muted-foreground">Claude tar hensyn til dette i menyen og når kurven fylles på Oda.</span>
      </label>
      {changed && (
        <Button size="sm" className="w-full" disabled={busy}>
          {busy ? "Lagrer …" : "Lagre"}
        </Button>
      )}
      {message && !changed && <p className="text-muted-foreground">{message.text}</p>}
      {message && !message.ok && changed && <p className="text-danger">{message.text}</p>}
    </form>
  );
}
