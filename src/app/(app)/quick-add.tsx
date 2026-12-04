"use client";

import { useState, useTransition } from "react";
import { ArrowUp, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { FollowUp } from "@/lib/ai/quick";
import { quickAddAnything, undoQuickAdd, type QuickResult } from "./quick-actions";

type Question = { sporsmal: string; alternativer: string[] };

/** One field for everything: "melk og bleier, smoothie til Ola, og minn meg på å ringe forsikringen torsdag". */
export function QuickAdd({ claude }: { claude: boolean }) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [undoId, setUndoId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<{ text: string; list: Question[] } | null>(null);
  const [followUp, setFollowUp] = useState<FollowUp | null>(null);
  const [busy, start] = useTransition();

  const handle = (value: string, res: QuickResult) => {
    if (res.ok === "ask") {
      setQuestions({ text: value, list: res.questions });
      return;
    }
    setQuestions(null);
    setMessage(res.ok ? (res.message ? { ok: true, text: res.message } : null) : { ok: false, text: res.error });
    setAnswer(res.ok ? (res.answer ?? null) : null);
    setUndoId(res.ok ? (res.undoId ?? null) : null);
    setFollowUp(res.ok ? (res.followUp ?? null) : null);
    if (res.ok) setText("");
  };

  return (
    <div>
      <form
        className="flex items-center gap-2 rounded-full border border-border bg-surface pl-4 pr-1.5 focus-within:border-accent"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const value = text;
          setMessage(null);
          setAnswer(null);
          setUndoId(null);
          start(async () => handle(value, await quickAddAnything(value)));
        }}
      >
        <Plus className="size-5 shrink-0 text-muted-foreground" />
        <input
          className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
          placeholder={claude ? "Melk, fjern middag fredag, hva mangler til tacoen?" : "Legg til varer: melk, egg, 2 avokado"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="send"
          aria-label="Legg til hva som helst"
        />
        <button
          aria-label="Legg til"
          disabled={busy || !text.trim()}
          className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
        >
          <ArrowUp className={`size-5 ${busy ? "animate-pulse" : ""}`} />
        </button>
      </form>
      {busy && !questions && !followUp && <p className="mt-2 px-4 text-sm text-muted-foreground">Claude sorterer …</p>}
      {answer && <p className="mt-3 whitespace-pre-line rounded-lg border border-border bg-surface p-3 text-sm">{answer}</p>}
      {message && (
        <div className="mt-2 flex items-start gap-3 px-4 text-sm">
          <p className={`flex-1 ${message.ok ? "text-muted-foreground" : "text-danger"}`}>{message.text}</p>
          {undoId && (
            <button
              type="button"
              disabled={busy}
              className="shrink-0 font-medium underline disabled:opacity-50"
              onClick={() =>
                start(async () => {
                  const res = await undoQuickAdd(undoId);
                  setUndoId(null);
                  setFollowUp(null);
                  setAnswer(null);
                  setMessage(res.ok ? { ok: true, text: "Angret. Alt er som før." } : { ok: false, text: res.error });
                })
              }
            >
              Angre
            </button>
          )}
        </div>
      )}
      {questions && (
        <QuestionDialog
          key={questions.text}
          text={questions.text}
          questions={questions.list}
          busy={busy}
          onClose={() => setQuestions(null)}
          onAnswer={(answers) => start(async () => handle(questions.text, await quickAddAnything(questions.text, answers)))}
        />
      )}
      {followUp && (
        <FollowUpDialog
          followUp={followUp}
          busy={busy}
          onChoose={(tekst) => {
            if (!tekst) {
              setFollowUp(null);
              return;
            }
            start(async () => handle(tekst, await quickAddAnything(tekst)));
          }}
        />
      )}
    </div>
  );
}

/** A question after something was done, e.g. "Vil dere endre middagen?" when an evening event is removed. */
function FollowUpDialog({ followUp, busy, onChoose }: { followUp: FollowUp; busy: boolean; onChoose: (tekst: string | null) => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label="Spørsmål">
      <div className="w-full max-w-md rounded-t-2xl bg-background p-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] sm:rounded-2xl">
        <p className="text-lg font-medium">{followUp.sporsmal}</p>
        <div className="mt-4 space-y-2">
          {followUp.valg.map((v) => (
            <Button key={v.label} className="w-full" variant={v.tekst ? "primary" : "outline"} disabled={busy} onClick={() => onChoose(v.tekst)}>
              {busy && v.tekst ? "Jobber …" : v.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Claude's follow-up questions, with tap-to-pick answers and room to write your own. */
function QuestionDialog({
  text,
  questions,
  busy,
  onClose,
  onAnswer,
}: {
  text: string;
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
          onAnswer(questions.map((q, i) => ({ sporsmal: q.sporsmal, svar: answers[i].trim() || "Velg det som er vanlig" })));
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">«{text}»</p>
            <h2 className="text-lg font-medium">Noen raske spørsmål</h2>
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
          {busy ? "Legger til …" : "Legg til"}
        </Button>
      </form>
    </div>
  );
}
