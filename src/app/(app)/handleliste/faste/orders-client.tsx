"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { QuickOrder } from "@/lib/shopping/quick-orders";
import { useSafeTransition } from "@/components/safe-transition";
import { deleteQuickOrder, orderToList, saveQuickOrder } from "./actions";

export function OrderCard({ order }: { order: QuickOrder }) {
  const [portions, setPortions] = useState(String(order.servings));
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useSafeTransition();

  return (
    <li className="rounded-lg border border-border bg-surface p-4 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">{order.name}</p>
          <p className="text-muted-foreground">
            {order.ingredients.join(", ")} <span className="whitespace-nowrap">({order.servings} {order.servings === 1 ? "porsjon" : "porsjoner"})</span>
          </p>
        </div>
        <button type="button" aria-label={`Endre ${order.name}`} onClick={() => setEditing(!editing)} className="grid size-9 shrink-0 place-items-center rounded-full bg-muted">
          <Pencil className="size-4" />
        </button>
      </div>
      {editing ? (
        <>
          <OrderForm order={order} onSaved={() => setEditing(false)} />
          <Button
            variant="ghost"
            size="sm"
            className="mt-2 w-full text-danger"
            disabled={busy}
            onClick={() => {
              if (confirm(`Slette ${order.name}?`)) start(async () => void (await deleteQuickOrder(order.id)));
            }}
          >
            <Trash2 /> Slett
          </Button>
        </>
      ) : (
        <div className="mt-3 flex items-center gap-2">
          <label className="flex items-center gap-2 text-muted-foreground">
            Porsjoner
            <Input className="h-10 w-16 text-center" inputMode="decimal" value={portions} onChange={(e) => setPortions(e.target.value)} />
          </label>
          <Button
            size="sm"
            className="flex-1"
            disabled={busy}
            onClick={() =>
              start(async () => {
                const res = await orderToList(order.id, Number(portions.replace(",", ".")));
                setMessage(res.ok ? { ok: true, text: res.message ?? "Lagt til." } : { ok: false, text: res.error });
              })
            }
          >
            <Plus /> Legg på listen
          </Button>
        </div>
      )}
      {message && <p className={`mt-2 ${message.ok ? "text-muted-foreground" : "text-danger"}`}>{message.text}</p>}
    </li>
  );
}

export function OrderForm({ order, onSaved }: { order: QuickOrder | null; onSaved?: () => void }) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useSafeTransition();
  return (
    <form
      className="mt-3 space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const el = e.currentTarget;
        start(async () => {
          const res = await saveQuickOrder(order?.id ?? null, form);
          setMessage(res.ok ? { ok: true, text: res.message ?? "Lagret." } : { ok: false, text: res.error });
          if (res.ok) {
            if (!order) el.reset();
            onSaved?.();
          }
        });
      }}
    >
      <Input name="name" placeholder="Navn, f.eks. Grønn smoothie" defaultValue={order?.name ?? ""} required />
      <label className="flex items-center gap-2 text-muted-foreground">
        Ingrediensene gjelder for
        <Input name="servings" className="h-10 w-16 text-center" inputMode="decimal" defaultValue={order?.servings ?? 1} />
        porsjoner
      </label>
      <textarea
        name="ingredients"
        rows={5}
        className="w-full rounded-md border border-border bg-surface p-3"
        placeholder={"Én per linje, mengde først:\n1 banan\n½ avokado\n1 dl frossen mango"}
        defaultValue={order?.ingredients.join("\n") ?? ""}
        required
      />
      <Button className="w-full" disabled={busy}>
        {busy ? "Lagrer …" : "Lagre"}
      </Button>
      {message && <p className={message.ok ? "text-muted-foreground" : "text-danger"}>{message.text}</p>}
    </form>
  );
}
