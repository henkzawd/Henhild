"use client";

import { useState, useTransition } from "react";
import { ArrowUp, Plus } from "lucide-react";
import { quickAddAnything } from "./quick-actions";

/** One field for everything: "melk og bleier, og minn meg på å ringe forsikringen torsdag". */
export function QuickAdd({ claude }: { claude: boolean }) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();

  return (
    <div>
      <form
        className="flex items-center gap-2 rounded-full border border-border bg-surface pl-4 pr-1.5 focus-within:border-accent"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const value = text;
          setMessage(null);
          start(async () => {
            const res = await quickAddAnything(value);
            setMessage(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error });
            if (res.ok) setText("");
          });
        }}
      >
        <Plus className="size-5 shrink-0 text-muted-foreground" />
        <input
          className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
          placeholder={claude ? "Melk, bleier, minn meg på å ringe forsikringen torsdag" : "Legg til varer: melk, egg, 2 avokado"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="send"
          aria-label="Legg til hva som helst"
        />
        <button
          aria-label="Legg til"
          disabled={busy || !text.trim()}
          className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
        >
          <ArrowUp className={`size-5 ${busy ? "animate-pulse" : ""}`} />
        </button>
      </form>
      {busy && <p className="mt-2 px-4 text-sm text-muted-foreground">Claude sorterer …</p>}
      {message && <p className={`mt-2 px-4 text-sm ${message.ok ? "text-muted-foreground" : "text-danger"}`}>{message.text}</p>}
    </div>
  );
}
