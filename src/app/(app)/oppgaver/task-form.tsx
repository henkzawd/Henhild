"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ActionResult } from "./actions";

type Member = { id: string; display_name: string };
export type TaskFormValues = {
  title: string;
  notes: string;
  date: string;
  time: string;
  recurrence: string;
  interval: number;
  intervalUnit: "days" | "weeks";
  who: string;
  remind: boolean;
  isPrivate: boolean;
  checklist: string;
};

export const EMPTY_TASK: TaskFormValues = {
  title: "",
  notes: "",
  date: "",
  time: "18:00",
  recurrence: "none",
  interval: 1,
  intervalUnit: "weeks",
  who: "both",
  remind: true,
  isPrivate: false,
  checklist: "",
};

const label = "mb-1 block text-sm text-muted-foreground";
const select = "h-12 w-full rounded-md border border-border bg-surface px-3 text-base";

export function TaskForm({
  action,
  initial,
  members,
  submitLabel,
}: {
  action: (prev: ActionResult | null, form: FormData) => Promise<ActionResult>;
  initial: TaskFormValues;
  members: Member[];
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const [recurrence, setRecurrence] = useState(initial.recurrence);
  const unitWord: Record<string, string> = { daily: "dag", weekly: "uke", monthly: "måned", yearly: "år" };

  return (
    <form action={formAction} className="space-y-5 px-5 pb-10">
      <div>
        <label className={label} htmlFor="title">
          Hva skal gjøres?
        </label>
        <Input id="title" name="title" defaultValue={initial.title} required placeholder="F.eks. vaske kjøleskapet" />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={label} htmlFor="date">
            {recurrence === "none" ? "Dato (valgfritt)" : "Første gang"}
          </label>
          <Input id="date" name="date" type="date" defaultValue={initial.date} />
        </div>
        <div>
          <label className={label} htmlFor="time">
            Klokkeslett
          </label>
          <Input id="time" name="time" type="time" defaultValue={initial.time} />
        </div>
      </div>

      <div>
        <label className={label} htmlFor="recurrence">
          Gjentas
        </label>
        <select id="recurrence" name="recurrence" className={select} value={recurrence} onChange={(e) => setRecurrence(e.target.value)}>
          <option value="none">Ikke</option>
          <option value="daily">Hver dag</option>
          <option value="weekly">Hver uke (samme ukedag)</option>
          <option value="monthly">Hver måned (samme dato)</option>
          <option value="yearly">Hvert år</option>
          <option value="after_done">En stund etter at den sist ble gjort</option>
        </select>
        {recurrence !== "none" && recurrence !== "after_done" && (
          <p className="mt-2 flex items-center gap-2 text-sm">
            Hver
            <Input name="interval" type="number" min={1} max={365} defaultValue={initial.interval} className="h-10 w-20 px-2 text-center" />
            . {unitWord[recurrence]}
          </p>
        )}
        {recurrence === "after_done" && (
          <p className="mt-2 flex items-center gap-2 text-sm">
            <Input name="interval" type="number" min={1} max={365} defaultValue={initial.interval} className="h-10 w-20 px-2 text-center" />
            <select name="interval_unit" defaultValue={initial.intervalUnit} className="h-10 rounded-md border border-border bg-surface px-2">
              <option value="days">dager</option>
              <option value="weeks">uker</option>
            </select>
            etter sist gang
          </p>
        )}
        {recurrence === "after_done" && (
          <p className="mt-1 text-xs text-muted-foreground">Passer for ting som ikke må skje på en fast dag, som å vaske kjøleskapet.</p>
        )}
      </div>

      <fieldset>
        <legend className={label}>Hvem</legend>
        <div className="grid grid-cols-2 gap-2">
          {[{ id: "both", display_name: "Begge" }, ...members, { id: "rotate", display_name: "Bytt på" }].map((m) => (
            <label key={m.id} className="flex h-12 items-center gap-2 rounded-md border border-border bg-surface px-3 has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
              <input type="radio" name="who" value={m.id} defaultChecked={initial.who === m.id} className="accent-[var(--color-primary)]" />
              {m.display_name}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="space-y-3">
        <label className="flex items-center gap-3">
          <input type="checkbox" name="remind" defaultChecked={initial.remind} className="size-5 accent-[var(--color-primary)]" />
          Send påminnelse på telefonen
        </label>
        <label className="flex items-center gap-3">
          <input type="checkbox" name="private" defaultChecked={initial.isPrivate} className="size-5 accent-[var(--color-primary)]" />
          Privat (bare jeg ser den)
        </label>
      </div>

      <div>
        <label className={label} htmlFor="checklist">
          Sjekkliste (én ting per linje, valgfritt)
        </label>
        <textarea id="checklist" name="checklist" rows={3} defaultValue={initial.checklist} className="w-full rounded-md border border-border bg-surface p-3 text-base" />
      </div>
      <div>
        <label className={label} htmlFor="notes">
          Notat (valgfritt)
        </label>
        <textarea id="notes" name="notes" rows={2} defaultValue={initial.notes} className="w-full rounded-md border border-border bg-surface p-3 text-base" />
      </div>

      {state && !state.ok && <p className="text-sm text-danger">{state.error}</p>}
      <Button type="submit" className="w-full" disabled={pending}>
        {submitLabel}
      </Button>
    </form>
  );
}
