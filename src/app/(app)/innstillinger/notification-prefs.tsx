"use client";

import { useState } from "react";
import { useSafeTransition } from "@/components/safe-transition";
import { setNotificationPrefs } from "./push-actions";

type Prefs = { morning_brief_enabled: boolean; weekly_summary_enabled: boolean; notify_tasks: boolean };

const LABELS: { key: keyof Prefs; label: string; hint: string }[] = [
  { key: "morning_brief_enabled", label: "Morgenvarsel kl. 07", hint: "Dagens middag, oppgaver og avtaler" },
  { key: "weekly_summary_enabled", label: "Ukesoppsummering søndag kl. 19", hint: "Neste ukes middager, oppgaver, planer og budsjett" },
  { key: "notify_tasks", label: "Påminnelser om oppgaver", hint: "Når en oppgave skal gjøres" },
];

export function NotificationPrefs({ initial }: { initial: Prefs }) {
  const [prefs, setPrefs] = useState(initial);
  const [, start] = useSafeTransition();
  return (
    <ul className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
      {LABELS.map(({ key, label, hint }) => (
        <li key={key}>
          <label className="flex min-h-14 items-center gap-3 px-4 py-2">
            <span className="flex-1">
              <span className="block">{label}</span>
              <span className="block text-xs text-muted-foreground">{hint}</span>
            </span>
            <input
              type="checkbox"
              className="size-6 accent-[var(--color-primary)]"
              checked={prefs[key]}
              onChange={(e) => {
                const value = e.target.checked;
                setPrefs((p) => ({ ...p, [key]: value }));
                start(
                  () => setNotificationPrefs({ [key]: value }),
                  () => setPrefs((p) => ({ ...p, [key]: !value })),
                );
              }}
            />
          </label>
        </li>
      ))}
    </ul>
  );
}
