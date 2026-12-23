"use client";

import { useState } from "react";
import { CalendarPlus, Pencil, TriangleAlert, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSafeTransition } from "@/components/safe-transition";
import { addCalendar, removeCalendar, renameCalendar } from "./actions";

type Feed = { id: string; name: string; host: string; error: string | null };

export function CalendarFeeds({ feeds }: { feeds: Feed[] }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useSafeTransition();
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      {feeds.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          {feeds.map((f) => (
            <li key={f.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                {editing === f.id ? (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const value = new FormData(e.currentTarget).get("name") as string;
                      start(async () => {
                        const res = await renameCalendar(f.id, value);
                        if (res.ok) setEditing(null);
                        else setResult({ ok: false, text: res.error });
                      });
                    }}
                  >
                    <Input name="name" defaultValue={f.name} autoFocus className="h-10" aria-label="Nytt navn" />
                    <Button size="sm" disabled={busy}>
                      Lagre
                    </Button>
                  </form>
                ) : (
                  <button type="button" className="flex items-center gap-1.5 text-left font-medium" onClick={() => setEditing(f.id)}>
                    {f.name} <Pencil className="size-3.5 text-muted-foreground" aria-label="Endre navn" />
                  </button>
                )}
                <p className="truncate text-xs text-muted-foreground">{f.host}</p>
                {f.error && (
                  <p className="mt-1 flex items-center gap-1 text-xs text-danger">
                    <TriangleAlert className="size-3.5" /> Fikk ikke lest kalenderen sist: {f.error}
                  </p>
                )}
              </div>
              <button
                aria-label={`Fjern ${f.name}`}
                className="grid size-10 place-items-center rounded-full text-muted-foreground active:bg-muted"
                disabled={busy}
                onClick={() => start(() => removeCalendar(f.id))}
              >
                <Trash2 className="size-5" strokeWidth={1.5} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="space-y-3 rounded-lg border border-border bg-surface p-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const res = await addCalendar(name, url);
            setResult(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error });
            if (res.ok) {
              setName("");
              setUrl("");
            }
          });
        }}
      >
        <p className="font-medium">Legg til kalender</p>
        <Input placeholder="Navn, f.eks. «Min kalender»" value={name} onChange={(e) => setName(e.target.value)} />
        <Input
          placeholder="Hemmelig adresse (https:// eller webcal://)"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          inputMode="url"
          autoComplete="off"
          required
        />
        <Button className="w-full" disabled={busy || !url.trim()}>
          <CalendarPlus /> {busy ? "Sjekker kalenderen …" : "Koble til"}
        </Button>
        {result && <p className={result.ok ? "text-muted-foreground" : "text-danger"}>{result.text}</p>}
      </form>
    </div>
  );
}
