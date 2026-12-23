"use client";

import { useOptimistic, useState } from "react";
import Link from "next/link";
import { AlarmClock, Check, ChevronDown, CircleAlert, Lock, Pencil, Repeat, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeRecurrence } from "@/lib/tasks/recurrence";
import { BUCKET_LABELS, bucketOf, describeDue, type Bucket } from "@/lib/tasks/group";
import { SNOOZE_LABELS, snoozeUntil, type SnoozePreset } from "@/lib/tasks/snooze";
import type { TaskRow } from "@/lib/tasks/core";
import { cn } from "@/lib/utils";
import { useSafeTransition } from "@/components/safe-transition";
import { markDone, quickAddTask, snooze, toggleChecklistItem, type ActionResult } from "./actions";

export type Member = { id: string; display_name: string; avatar_color: string | null };
type History = { id: string; completed_at: string; completed_by: string | null; task: { id: string; title: string } | null };

/** A change shown before it is saved. Without a patch the task disappears (done). */
type Shown = { id: string; patch?: (now: TaskRow) => Partial<TaskRow> };

const ORDER: Bucket[] = ["overdue", "today", "week", "later", "nodate"];

export function TaskList({
  tasks,
  members,
  me,
  today,
  focusId,
  history,
}: {
  tasks: TaskRow[];
  members: Member[];
  me: string;
  today: string;
  focusId: string | null;
  history: History[];
}) {
  const [openId, setOpenId] = useState<string | null>(focusId);
  const [mine, setMine] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // Shown at once; goes back by itself if it can't be saved.
  const [shown, show] = useOptimistic(tasks, (list: TaskRow[], change: Shown) =>
    change.patch ? list.map((t) => (t.id === change.id ? { ...t, ...change.patch!(t) } : t)) : list.filter((t) => t.id !== change.id),
  );
  const [pending, start] = useSafeTransition();
  const [quick, setQuick] = useState("");
  const [showHistory, setShowHistory] = useState(false);

  const run = (action: () => Promise<ActionResult>, change?: Shown) =>
    start(async () => {
      if (change) show(change);
      const res = await action();
      setMessage(res.ok ? (res.message ? { ok: true, text: res.message } : null) : { ok: false, text: res.error });
    });
  const done = (t: TaskRow) => run(() => markDone(t.id, t.due_at), { id: t.id });

  const visible = mine ? shown.filter((t) => !t.assignee_id || t.assignee_id === me) : shown;
  const groups = ORDER.map((b) => ({
    bucket: b,
    items: visible.filter((t) => bucketOf(t.snoozed_until ?? t.due_at, today) === b),
  })).filter((g) => g.items.length);
  const name = (id: string | null) => members.find((m) => m.id === id)?.display_name ?? null;

  return (
    <div className="space-y-5 px-5 pb-10">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!quick.trim()) return;
          const title = quick;
          setQuick("");
          start(
            async () => {
              const res = await quickAddTask(title);
              setMessage(res.ok ? null : { ok: false, text: res.error });
              if (!res.ok) setQuick((q) => q || title);
            },
            () => setQuick((q) => q || title), // nothing they wrote is lost
          );
        }}
        className="flex gap-2"
      >
        <input
          value={quick}
          onChange={(e) => setQuick(e.target.value)}
          placeholder="Rask oppgave uten dato …"
          aria-label="Rask oppgave"
          className="h-12 min-w-0 flex-1 rounded-md border border-border bg-surface px-4 text-base placeholder:text-muted-foreground focus:border-accent focus:outline-none"
        />
        <Button type="submit" size="icon" className="rounded-md" aria-label="Legg til" disabled={!quick.trim() || pending}>
          <Check />
        </Button>
      </form>

      <div className="flex gap-2 text-sm">
        {[
          [false, "Alle"],
          [true, "Mine"],
        ].map(([value, label]) => (
          <button
            key={String(label)}
            type="button"
            onClick={() => setMine(value as boolean)}
            className={cn("rounded-full px-3 py-1.5", mine === value ? "bg-primary text-primary-foreground" : "bg-muted")}
          >
            {label}
          </button>
        ))}
      </div>

      {message && (
        <p role="status" className="flex items-center gap-2 text-sm">
          {message.ok ? <Check className="size-4 text-success" /> : <CircleAlert className="size-4 shrink-0 text-danger" />} {message.text}
        </p>
      )}

      {groups.length === 0 && (
        <p className="pt-6 text-center text-muted-foreground">Ingen oppgaver. Godt jobba!</p>
      )}

      {groups.map((g) => (
        <section key={g.bucket}>
          <h2 className={cn("mb-1.5 text-xs font-medium uppercase tracking-wide", g.bucket === "overdue" ? "text-danger" : "text-muted-foreground")}>
            {BUCKET_LABELS[g.bucket]}
          </h2>
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {g.items.map((t) => {
              const isOpen = openId === t.id;
              const due = t.snoozed_until ?? t.due_at;
              const rec = describeRecurrence(t.recurrence, t.recurrence_interval);
              const who = t.rotate ? `${name(t.assignee_id) ?? "?"} sin tur` : name(t.assignee_id);
              const checklistDone = t.checklist.filter((c) => c.done).length;
              return (
                <li key={t.id} className={cn(focusId === t.id && "bg-accent-soft/40")}>
                  <div className="flex min-h-14 items-center gap-3 px-4">
                    <button
                      type="button"
                      aria-label={`Marker ${t.title} som gjort`}
                      onClick={() => done(t)}
                      className="flex size-7 shrink-0 items-center justify-center rounded-full border-2 border-border active:bg-muted"
                    />
                    <button type="button" className="min-w-0 flex-1 py-2 text-left" onClick={() => setOpenId(isOpen ? null : t.id)}>
                      <span className="block">{t.title}</span>
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                        {due && (
                          <span className={cn("inline-flex items-center gap-1", g.bucket === "overdue" && "text-danger")}>
                            {t.snoozed_until && <AlarmClock className="size-3" />}
                            {describeDue(due, today)}
                          </span>
                        )}
                        {rec && (
                          <span className="inline-flex items-center gap-1">
                            <Repeat className="size-3" /> {rec}
                          </span>
                        )}
                        {who && (
                          <span className="inline-flex items-center gap-1">
                            <Users className="size-3" /> {who}
                          </span>
                        )}
                        {t.is_private && <Lock className="size-3" aria-label="Privat" />}
                        {t.checklist.length > 0 && (
                          <span>
                            {checklistDone}/{t.checklist.length}
                          </span>
                        )}
                      </span>
                    </button>
                    <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")} />
                  </div>
                  {isOpen && (
                    <div className="space-y-3 border-t border-border bg-muted/40 px-4 py-3 text-sm">
                      {t.notes && <p className="whitespace-pre-line">{t.notes}</p>}
                      {t.checklist.length > 0 && (
                        <ul className="space-y-1">
                          {t.checklist.map((c, i) => (
                            <li key={i}>
                              <label className="flex items-center gap-3 py-1">
                                <input
                                  type="checkbox"
                                  checked={c.done}
                                  onChange={() =>
                                    run(() => toggleChecklistItem(t.id, i, !c.done), {
                                      id: t.id,
                                      patch: (now) => ({ checklist: now.checklist.map((x, j) => (j === i ? { ...x, done: !c.done } : x)) }),
                                    })
                                  }
                                  className="size-5 accent-[var(--color-primary)]"
                                />
                                <span className={cn(c.done && "text-muted-foreground line-through")}>{c.text}</span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      )}
                      <div>
                        <p className="mb-2 text-muted-foreground">Utsett</p>
                        <div className="grid grid-cols-4 gap-2">
                          {(Object.keys(SNOOZE_LABELS) as SnoozePreset[]).map((p) => (
                            <Button
                              key={p}
                              size="sm"
                              variant="outline"
                              className="px-2"
                              onClick={() => run(() => snooze(t.id, p), { id: t.id, patch: () => ({ snoozed_until: snoozeUntil(p).toISOString() }) })}
                            >
                              {SNOOZE_LABELS[p]}
                            </Button>
                          ))}
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" className="flex-1" onClick={() => done(t)}>
                          <Check /> Gjort
                        </Button>
                        <Link href={`/oppgaver/${t.id}`} className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-4">
                          <Pencil className="size-4" /> Endre
                        </Link>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {history.length > 0 && (
        <section>
          <button
            type="button"
            onClick={() => setShowHistory(!showHistory)}
            className="flex items-center gap-1 py-2 text-sm text-muted-foreground"
            aria-expanded={showHistory}
          >
            <ChevronDown className={cn("size-4 transition-transform", !showHistory && "-rotate-90")} /> Nylig gjort
          </button>
          {showHistory && (
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface text-sm">
              {history.map((h) => (
                <li key={h.id} className="flex justify-between gap-3 px-4 py-2.5">
                  <span className="truncate">{h.task?.title ?? "Slettet oppgave"}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {name(h.completed_by) ?? ""} · {describeDue(h.completed_at, today)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
