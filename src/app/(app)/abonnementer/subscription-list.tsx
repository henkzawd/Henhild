"use client";

import { useState } from "react";
import { Bell, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDay } from "@/lib/dates";
import { BILLING_LABELS, kr, type Billing, type Subscription } from "@/lib/subscriptions";
import { useSafeTransition } from "@/components/safe-transition";
import { deleteSubscription, saveSubscription, type SubscriptionInput } from "./actions";

const EMPTY: SubscriptionInput = {
  name: "",
  amount_nok: 0,
  billing: "month",
  next_charge: null,
  category: null,
  notes: null,
  remind_before_renewal: true,
  active: true,
  binding_until: null,
  owner_id: null,
};

type Member = { id: string; name: string };

export function SubscriptionList({
  subscriptions,
  today,
  members,
}: {
  subscriptions: Subscription[];
  today: string;
  members: Member[];
}) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const active = subscriptions.filter((s) => s.active);
  const stopped = subscriptions.filter((s) => !s.active);

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-lg font-medium">Faste kostnader</h2>
        {editing !== "new" && (
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            <Plus /> Legg til
          </Button>
        )}
      </div>
      {editing === "new" && <SubscriptionForm initial={EMPTY} id={null} members={members} onDone={() => setEditing(null)} />}
      {active.length === 0 && editing !== "new" && (
        <p className="text-sm text-muted-foreground">
          Ingen ennå. Legg dem inn selv, eller last opp en kontoutskrift nedenfor, så finner appen dem for dere.
        </p>
      )}
      <ul className="mt-2 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
        {[...active, ...stopped].map((s) =>
          editing === s.id ? (
            <li key={s.id} className="p-2">
              <SubscriptionForm id={s.id} initial={s} members={members} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <li key={s.id}>
              <button className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-muted" onClick={() => setEditing(s.id)}>
                <span className={`min-w-0 flex-1 ${s.active ? "" : "opacity-50"}`}>
                  <span className="block truncate font-medium">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {[
                      s.category,
                      members.find((m) => m.id === s.owner_id)?.name,
                      s.active && s.binding_until && s.binding_until >= today && `Bundet til ${formatDay(s.binding_until, { day: "numeric", month: "short", year: "numeric" })}`,
                      !s.active && "Sagt opp",
                      s.active && s.next_charge && s.next_charge >= today && `Neste trekk ${formatDay(s.next_charge, { day: "numeric", month: "short" })}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                {(s.reminder_task_id || s.binding_task_id) && <Bell className="size-4 text-muted-foreground" aria-label="Påminnelse før fornyelse" />}
                <span className={`text-right tabular-nums ${s.active ? "" : "opacity-50"}`}>
                  <span className="block">{kr(s.amount_nok)}</span>
                  <span className="block text-xs text-muted-foreground">{BILLING_LABELS[s.billing]}</span>
                </span>
              </button>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

function SubscriptionForm({
  id,
  initial,
  members,
  onDone,
}: {
  id: string | null;
  initial: SubscriptionInput;
  members: Member[];
  onDone: () => void;
}) {
  const [v, setV] = useState<SubscriptionInput>(initial);
  const [amount, setAmount] = useState(initial.amount_nok ? String(initial.amount_nok).replace(".", ",") : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();
  const set = (patch: Partial<SubscriptionInput>) => setV((x) => ({ ...x, ...patch }));
  const long = v.billing === "year" || v.billing === "halfyear" || v.billing === "quarter";

  return (
    <form
      className="space-y-3 rounded-lg border border-border bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await saveSubscription(id, { ...v, amount_nok: Number(amount.replace(/\s/g, "").replace(",", ".")) });
          if (!res.ok) return setError(res.error);
          onDone();
        });
      }}
    >
      <Input placeholder="Navn, f.eks. Netflix" value={v.name} onChange={(e) => set({ name: e.target.value })} required />
      <div className="flex gap-2">
        <Input
          aria-label="Beløp i kroner"
          inputMode="decimal"
          placeholder="Beløp"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          required
        />
        <select
          aria-label="Hvor ofte"
          className="h-12 rounded-md border border-border bg-surface px-3"
          value={v.billing}
          onChange={(e) => set({ billing: e.target.value as Billing })}
        >
          {Object.entries(BILLING_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <label className="block text-sm">
        <span className="text-muted-foreground">Neste trekk (valgfritt)</span>
        <Input type="date" value={v.next_charge ?? ""} onChange={(e) => set({ next_charge: e.target.value || null })} />
      </label>
      <label className="block text-sm">
        <span className="text-muted-foreground">Bundet til (valgfritt) – dere får beskjed to uker før</span>
        <Input type="date" value={v.binding_until ?? ""} onChange={(e) => set({ binding_until: e.target.value || null })} />
      </label>
      <select
        aria-label="Hvem sitt abonnement"
        className="h-12 w-full rounded-md border border-border bg-surface px-3"
        value={v.owner_id ?? ""}
        onChange={(e) => set({ owner_id: e.target.value || null })}
      >
        <option value="">Felles</option>
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <Input placeholder="Kategori, f.eks. Strømming" value={v.category ?? ""} onChange={(e) => set({ category: e.target.value })} />
      {long && (
        <label className="flex items-center gap-3 text-sm">
          <input
            type="checkbox"
            className="size-5 accent-[var(--color-primary)]"
            checked={v.remind_before_renewal}
            onChange={(e) => set({ remind_before_renewal: e.target.checked })}
          />
          Minn oss på det to uker før fornyelse
        </label>
      )}
      {id && (
        <label className="flex items-center gap-3 text-sm">
          <input
            type="checkbox"
            className="size-5 accent-[var(--color-primary)]"
            checked={!v.active}
            onChange={(e) => set({ active: !e.target.checked })}
          />
          Sagt opp (telles ikke med)
        </label>
      )}
      {error && <p className="text-sm text-danger">{error}</p>}
      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy}>
          Lagre
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          Avbryt
        </Button>
      </div>
      {id && (
        <button
          type="button"
          className="w-full py-2 text-sm text-danger"
          onClick={() => start(async () => void (await deleteSubscription(id), onDone()))}
        >
          Slett
        </button>
      )}
    </form>
  );
}
