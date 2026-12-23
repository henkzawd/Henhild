"use client";

import { useOptimistic, useState } from "react";
import Link from "next/link";
import { Check } from "lucide-react";
import { describeDue } from "@/lib/tasks/group";
import { useSafeTransition } from "@/components/safe-transition";
import { markDone } from "./oppgaver/actions";

type Item = { id: string; title: string; due: string | null; dueAt: string | null };

/** Today's tasks with a quick "done" circle. */
export function TodayTasks({ tasks, today }: { tasks: Item[]; today: string }) {
  // Gone at once; comes back by itself if it can't be saved.
  const [shown, hide] = useOptimistic(tasks, (list: Item[], id: string) => list.filter((t) => t.id !== id));
  const [message, setMessage] = useState<string | null>(null);
  const [, start] = useSafeTransition();

  return (
    <>
      {shown.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          {shown.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-2 py-1">
              <button
                aria-label={`Gjort: ${t.title}`}
                className="grid size-11 shrink-0 place-items-center rounded-full active:bg-muted"
                onClick={() =>
                  start(async () => {
                    hide(t.id);
                    const res = await markDone(t.id, t.dueAt);
                    setMessage(res.ok ? (res.message ?? null) : res.error);
                  })
                }
              >
                <span className="grid size-6 place-items-center rounded-full border-2 border-border">
                  <Check className="size-3.5 opacity-0" />
                </span>
              </button>
              <Link href={`/oppgaver?oppgave=${t.id}`} className="min-w-0 flex-1 py-2">
                <span className="block truncate">{t.title}</span>
                {t.due && <span className="block text-xs text-muted-foreground">{describeDue(t.due, today)}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {message && <p className="mt-2 text-sm text-muted-foreground">{message}</p>}
    </>
  );
}
