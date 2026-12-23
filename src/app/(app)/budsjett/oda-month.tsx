"use client";

import { useState } from "react";
import { formatDay } from "@/lib/dates";
import { kroner } from "@/lib/shopping/prices";
import type { MonthOrder } from "@/lib/shopping/order";
import { useSafeTransition } from "@/components/safe-transition";
import { setOrderTotal } from "../handleliste/week-actions";

/** «Oda i januar: 5 900 av ca. 8 700 kr». From orders marked «Bestilt»; a goal to steer by, not a limit. */
export function OdaMonth({ month, orders, goal }: { month: string; orders: MonthOrder[]; goal: number }) {
  const total = orders.reduce((s, o) => s + o.total, 0);
  const name = formatDay(`${month}-15`, { month: "long" }).toLowerCase();
  return (
    <section className="rounded-lg border border-border bg-surface p-4">
      <p className="text-base">
        <span className="font-medium">Oda i {name}:</span> <span className="tabular-nums">{total.toLocaleString("nb-NO")}</span>
        <span className="text-muted-foreground"> av ca. {kroner(goal)}</span>
      </p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, (total / Math.max(1, goal)) * 100)}%` }} />
      </div>
      {orders.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-muted-foreground">
            {orders.length} {orders.length === 1 ? "bestilling" : "bestillinger"}
          </summary>
          <ul className="mt-2 divide-y divide-border">
            {orders.map((o) => (
              <OrderRow key={o.id} order={o} />
            ))}
          </ul>
        </details>
      ) : (
        <p className="mt-2 text-muted-foreground">Fylles ut når dere trykker «Bestilt» på handlelisten.</p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">Regnes for seg selv, og blandes ikke med tallene fra kontoutskriften.</p>
    </section>
  );
}

function OrderRow({ order }: { order: MonthOrder }) {
  const [value, setValue] = useState(String(order.total));
  const [failed, setFailed] = useState(false);
  const [busy, start] = useSafeTransition();
  const save = () => {
    if (!value || Number(value) === order.total) return setValue(String(order.total));
    start(async () => setFailed(!(await setOrderTotal(order.id, Number(value))).ok));
  };
  return (
    <li className="flex items-center justify-between gap-3 py-2">
      <span>{formatDay(order.ordered_on, { weekday: "long", day: "numeric", month: "short" })}</span>
      <label className="flex items-center gap-1">
        <span className="sr-only">Sum</span>
        <input
          inputMode="numeric"
          className="h-10 w-24 rounded-md border border-border bg-background px-2 text-right text-base tabular-nums"
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value.replace(/\D/g, "").slice(0, 5))}
          onBlur={save}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        kr
        {failed && <span className="text-danger">Ikke lagret</span>}
      </label>
    </li>
  );
}
