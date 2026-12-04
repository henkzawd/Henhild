"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type Question = { sporsmal: string; alternativer: string[] };

/** Claude's follow-up questions, with tap-to-pick answers and room to write your own. */
export function QuestionDialog({
  text,
  questions,
  busy,
  onClose,
  onAnswer,
  title = "Noen raske spørsmål",
  submitLabel = "Legg til",
  busyLabel = "Legger til …",
  emptyAnswer = "Velg det som er vanlig",
}: {
  text?: string;
  title?: string;
  submitLabel?: string;
  busyLabel?: string;
  /** Sent for a question left unanswered. */
  emptyAnswer?: string;
  questions: Question[];
  busy: boolean;
  onClose: () => void;
  onAnswer: (answers: { sporsmal: string; svar: string }[]) => void;
}) {
  const [answers, setAnswers] = useState<string[]>(questions.map(() => ""));
  const set = (i: number, v: string) => setAnswers((a) => a.map((x, j) => (j === i ? v : x)));

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label="Spørsmål fra Claude">
      <form
        className="max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-background p-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] sm:rounded-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          onAnswer(questions.map((q, i) => ({ sporsmal: q.sporsmal, svar: answers[i].trim() || emptyAnswer })));
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            {text && <p className="text-sm text-muted-foreground">«{text}»</p>}
            <h2 className="text-lg font-medium">{title}</h2>
          </div>
          <button type="button" aria-label="Lukk" onClick={onClose} className="grid size-9 place-items-center rounded-full bg-muted">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-4 space-y-5">
          {questions.map((q, i) => (
            <fieldset key={q.sporsmal}>
              <legend className="mb-2 font-medium">{q.sporsmal}</legend>
              <div className="flex flex-wrap gap-2">
                {q.alternativer.map((alt) => (
                  <button
                    key={alt}
                    type="button"
                    onClick={() => set(i, answers[i] === alt ? "" : alt)}
                    className={cn(
                      "rounded-full border px-3 py-1.5 text-sm",
                      answers[i] === alt ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface",
                    )}
                    aria-pressed={answers[i] === alt}
                  >
                    {alt}
                  </button>
                ))}
              </div>
              <input
                className="mt-2 h-10 w-full rounded-md border border-border bg-surface px-3 text-sm"
                placeholder="Eller skriv selv"
                value={q.alternativer.includes(answers[i]) ? "" : answers[i]}
                onChange={(e) => set(i, e.target.value)}
              />
            </fieldset>
          ))}
        </div>
        <Button className="mt-5 w-full" disabled={busy}>
          {busy ? busyLabel : submitLabel}
        </Button>
      </form>
    </div>
  );
}
