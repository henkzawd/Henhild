"use client";

import { useState, useTransition } from "react";
import { Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDay } from "@/lib/dates";
import { describeInterval } from "@/lib/shopping/running-low";
import { addStaple, saveStaple, type StapleInput } from "./actions";

type Row = {
  name: string;
  buyWhere: "liste" | "butikk";
  store: string | null;
  intervalDays: number;
  ownInterval: boolean;
  muted: boolean;
  times: number;
  lastBought: string;
};

export function StapleRow({ item }: { item: Row }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-muted" onClick={() => setOpen(!open)}>
        {item.buyWhere === "butikk" && <Store className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />}
        <span className="min-w-0 flex-1">
          <span className={`block ${item.muted ? "text-muted-foreground line-through" : "font-medium"}`}>{item.name}</span>
          <span className="block text-xs text-muted-foreground">
            {describeInterval(item.intervalDays)}
            {item.ownInterval ? "" : " (anslått)"}
            {item.buyWhere === "butikk" ? ` · ${item.store ? `hos ${item.store}` : "egen butikk"}` : ""} · sist{" "}
            {formatDay(item.lastBought, { day: "numeric", month: "short" })}
          </span>
        </span>
      </button>
      {open && (
        <div className="border-t border-border px-4 py-3">
          <StapleForm
            initial={{
              name: item.name,
              buy_where: item.buyWhere,
              store: item.store,
              interval_days: item.ownInterval ? item.intervalDays : null,
              muted: item.muted,
            }}
            guess={item.ownInterval ? null : item.intervalDays}
            onSave={saveStaple}
            onDone={() => setOpen(false)}
          />
        </div>
      )}
    </li>
  );
}

export function NewStaple() {
  const [key, setKey] = useState(0);
  return (
    <div className="mt-3">
      <StapleForm
        key={key}
        initial={{ name: "", buy_where: "liste", store: null, interval_days: null, muted: false }}
        guess={null}
        isNew
        onSave={addStaple}
        onDone={() => setKey((k) => k + 1)}
      />
    </div>
  );
}

function StapleForm({
  initial,
  guess,
  isNew = false,
  onSave,
  onDone,
}: {
  initial: StapleInput;
  guess: number | null;
  isNew?: boolean;
  onSave: (v: StapleInput) => Promise<{ ok: true; message?: string } | { ok: false; error: string }>;
  onDone: () => void;
}) {
  const [v, setV] = useState({ ...initial, interval: initial.interval_days === null ? "" : String(initial.interval_days) });
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const res = await onSave({
            name: v.name,
            buy_where: v.buy_where,
            store: v.store,
            interval_days: v.interval.trim() ? Number(v.interval) : null,
            muted: v.muted,
          });
          if (!res.ok) return setError(res.error);
          onDone();
        });
      }}
    >
      {isNew && <Input placeholder="Hva, f.eks. «kaffebønner»" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} required />}
      <div className="flex gap-2" role="radiogroup" aria-label="Hvor kjøpes det">
        {(
          [
            ["liste", "På handlelisten"],
            ["butikk", "I egen butikk"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={v.buy_where === value}
            onClick={() => setV({ ...v, buy_where: value })}
            className={`h-10 flex-1 rounded-md border ${v.buy_where === value ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {v.buy_where === "butikk" ? (
        <>
          <Input placeholder="Hvilken butikk, f.eks. «bakeriet på hjørnet»" value={v.store ?? ""} onChange={(e) => setV({ ...v, store: e.target.value })} />
          <p className="text-xs text-muted-foreground">
            Havner aldri på handlelisten eller i Oda-bestillingen. Dere får bare en påminnelse, og trykker «Kjøpt» når det er gjort.
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">Legges på handlelisten med ett trykk, og kommer da med i Oda-bestillingen.</p>
      )}
      <label className="flex items-center gap-2">
        <span className="shrink-0">Hver</span>
        <Input
          inputMode="numeric"
          className="h-10 w-24"
          placeholder={guess ? String(guess) : "antall"}
          value={v.interval}
          onChange={(e) => setV({ ...v, interval: e.target.value.replace(/\D/g, "") })}
          required={isNew}
        />
        <span>dag{guess && !v.interval ? " (anslått av appen)" : ""}</span>
      </label>
      {!isNew && (
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-5" checked={v.muted} onChange={(e) => setV({ ...v, muted: e.target.checked })} />
          Aldri foreslå denne
        </label>
      )}
      {error && <p className="text-danger">{error}</p>}
      <Button className="w-full" disabled={busy}>
        {busy ? "Lagrer …" : isNew ? "Legg til" : "Lagre"}
      </Button>
    </form>
  );
}
