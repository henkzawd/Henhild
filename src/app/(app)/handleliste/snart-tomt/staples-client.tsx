"use client";

import { useState } from "react";
import { Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDay } from "@/lib/dates";
import { describeInterval } from "@/lib/shopping/running-low";
import { FIXED_RHYTHMS } from "@/lib/shopping/fixed";
import { formatQuantity } from "@/lib/recipes/servings";
import { useSafeTransition } from "@/components/safe-transition";
import { addFixedItems, addStaple, saveStaple, type StapleInput } from "./actions";

type Row = {
  name: string;
  buyWhere: "liste" | "butikk";
  store: string | null;
  intervalDays: number;
  ownInterval: boolean;
  muted: boolean;
  lastBought: string | null;
  fixed: boolean;
  quantity: number | null;
  unit: string | null;
};

const rhythm = (days: number) => FIXED_RHYTHMS.find((r) => r.days === days)?.label ?? describeInterval(days);

export function StapleRow({ item }: { item: Row }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-muted" onClick={() => setOpen(!open)}>
        {item.buyWhere === "butikk" && <Store className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />}
        <span className="min-w-0 flex-1">
          <span className={`block ${item.muted ? "text-muted-foreground line-through" : "font-medium"}`}>
            {item.name}
            {item.fixed && item.quantity !== null && <span className="ml-2 text-sm font-normal text-muted-foreground">{formatQuantity(item.quantity, item.unit)}</span>}
          </span>
          <span className="block text-xs text-muted-foreground">
            {item.fixed ? rhythm(item.intervalDays) : describeInterval(item.intervalDays)}
            {item.ownInterval ? "" : " (anslått)"}
            {item.buyWhere === "butikk" ? ` · ${item.store ? `hos ${item.store}` : "egen butikk"}` : ""}
            {item.lastBought ? ` · sist ${formatDay(item.lastBought, { day: "numeric", month: "short" })}` : ""}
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
              fixed: item.fixed,
              quantity: item.quantity,
              unit: item.unit,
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

/** «bleier, 2 l melk, 18 egg»: everything they always buy, in one go. */
export function AddFixed({ ideas, first }: { ideas: string[]; first: boolean }) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useSafeTransition();
  const add = (value: string) =>
    start(async () => {
      const res = await addFixedItems(value);
      setMessage(res.ok ? { ok: true, text: res.message ?? "Lagt til." } : { ok: false, text: res.error });
      if (res.ok && value === text) setText("");
    });
  return (
    <div className="space-y-2">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) add(text);
        }}
      >
        <Input
          aria-label="Nye faste varer"
          placeholder={first ? "F.eks. «bleier, 2 l melk, 18 egg»" : "Legg til flere"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button disabled={busy || !text.trim()}>{busy ? "Lagrer …" : "Legg til"}</Button>
      </form>
      {ideas.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">Kjøpes ofte:</span>
          {ideas.map((name) => (
            <button key={name} type="button" disabled={busy} onClick={() => add(name)} className="rounded-full border border-border bg-surface px-3 py-1.5 text-sm">
              + {name}
            </button>
          ))}
        </div>
      )}
      {message && (
        <p role="status" className={`text-sm ${message.ok ? "text-muted-foreground" : "text-danger"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}

export function NewStaple() {
  const [key, setKey] = useState(0);
  return (
    <div className="mt-3">
      <StapleForm
        key={key}
        initial={{ name: "", buy_where: "liste", store: null, interval_days: null, muted: false, fixed: false, quantity: null, unit: null }}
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
  const [v, setV] = useState({
    ...initial,
    interval: initial.interval_days === null ? "" : String(initial.interval_days),
    amount: initial.quantity === null ? "" : `${String(initial.quantity).replace(".", ",")}${initial.unit ? ` ${initial.unit}` : ""}`,
  });
  const isFixed = v.fixed && v.buy_where === "liste";
  const days = Number(v.interval || 7);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();

  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        const amount = /^\s*(\d+(?:[.,]\d+)?)\s*(\S*)/.exec(v.amount);
        start(async () => {
          const res = await onSave({
            name: v.name,
            buy_where: v.buy_where,
            store: v.store,
            interval_days: isFixed ? days : v.interval.trim() ? Number(v.interval) : null,
            muted: v.muted,
            fixed: isFixed,
            quantity: amount ? Number(amount[1].replace(",", ".")) : null,
            unit: amount?.[2] || null,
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
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-5" checked={v.fixed} onChange={(e) => setV({ ...v, fixed: e.target.checked })} />
          Fast vare: legges på lista av seg selv
        </label>
      )}
      {isFixed ? (
        <>
          <div className="flex gap-2" role="radiogroup" aria-label="Hvor ofte">
            {FIXED_RHYTHMS.map((r) => (
              <button
                key={r.days}
                type="button"
                role="radio"
                aria-checked={days === r.days}
                onClick={() => setV({ ...v, interval: String(r.days) })}
                className={`h-10 flex-1 rounded-md border text-xs ${days === r.days ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
              >
                {r.label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2">
            <span className="shrink-0">Mengde</span>
            <Input className="h-10" placeholder="f.eks. «2 l» eller «1 pk»" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />
          </label>
        </>
      ) : (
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
      )}
      {!isNew && !isFixed && (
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
