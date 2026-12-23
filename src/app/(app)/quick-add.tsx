"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Mic, Plus, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { QuestionDialog, type Question } from "@/components/question-dialog";
import { useDictation } from "@/components/use-dictation";
import type { FollowUp } from "@/lib/ai/quick";
import { useSafeTransition } from "@/components/safe-transition";
import { quickAddAnything, saveSuggestedOrder, undoQuickAdd, type QuickResult } from "./quick-actions";

/**
 * Sends text to Claude and shows what happened: the result with «Angre», Claude's questions, and follow-ups
 * such as "Lagre som fast bestilling?". Used by the box on I dag and by the shopping list's field.
 */
export function useQuickAdd() {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [undoId, setUndoId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<{ text: string; list: Question[]; onOk?: () => void } | null>(null);
  const [followUp, setFollowUp] = useState<FollowUp | null>(null);
  const [busy, start] = useSafeTransition();

  const handle = (value: string, res: QuickResult, onOk?: () => void) => {
    if (res.ok === "ask") {
      setQuestions({ text: value, list: res.questions, onOk });
      return;
    }
    setQuestions(null);
    setMessage(res.ok ? (res.message ? { ok: true, text: res.message } : null) : { ok: false, text: res.error });
    setAnswer(res.ok ? (res.answer ?? null) : null);
    setUndoId(res.ok ? (res.undoId ?? null) : null);
    setFollowUp(res.ok ? (res.followUp ?? null) : null);
    if (res.ok) onOk?.();
  };

  const send = (value: string, onOk?: () => void) => {
    setMessage(null);
    setAnswer(null);
    setUndoId(null);
    start(async () => handle(value, await quickAddAnything(value), onOk));
  };

  const choose = (valg: FollowUp["valg"][number]) => {
    const save = valg.lagre;
    if (save) {
      setFollowUp(null);
      start(async () => {
        const res = await saveSuggestedOrder(save);
        setMessage(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error });
      });
    } else if (valg.tekst) {
      const tekst = valg.tekst;
      start(async () => handle(tekst, await quickAddAnything(tekst)));
    } else setFollowUp(null);
  };

  const status = (
    <>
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
          onAnswer={(answers) => start(async () => handle(questions.text, await quickAddAnything(questions.text, answers), questions.onOk))}
        />
      )}
      {followUp && <FollowUpDialog followUp={followUp} busy={busy} onChoose={choose} />}
    </>
  );

  return { send, busy, status, show: (text: string, ok = true) => setMessage({ ok, text }) };
}

/** One field for everything: "melk og bleier, smoothie til Ola, og minn meg på å ringe forsikringen torsdag". */
export function QuickAdd({ claude }: { claude: boolean }) {
  const [text, setText] = useState("");
  const quick = useQuickAdd();
  const busy = quick.busy;
  const dictation = useDictation(setText);
  const field = useRef<HTMLTextAreaElement>(null);

  // The box grows with the text, so a longer spoken message can be read and corrected.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const submit = () => {
    if (!text.trim() || busy) return;
    dictation.stop();
    quick.send(text, () => setText(""));
  };

  return (
    <div>
      <form
        className={`flex items-end gap-2 rounded-3xl border bg-surface py-1.5 pl-4 pr-1.5 focus-within:border-accent ${dictation.listening ? "border-accent" : "border-border"}`}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Plus className="mb-2.5 size-5 shrink-0 text-muted-foreground" />
        <textarea
          ref={field}
          rows={1}
          className="min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-base leading-6 outline-none placeholder:text-muted-foreground"
          placeholder={
            dictation.listening ? "Snakk nå …" : claude ? "Melk, fjern middag fredag, hva mangler til tacoen?" : "Legg til varer: melk, egg, 2 avokado"
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          enterKeyHint="send"
          aria-label="Legg til hva som helst"
        />
        {dictation.supported && (
          <button
            type="button"
            aria-label={dictation.listening ? "Stopp opptak" : "Snakk"}
            aria-pressed={dictation.listening}
            disabled={busy}
            onClick={() => (dictation.listening ? dictation.stop() : dictation.start(text))}
            className={`grid size-10 shrink-0 place-items-center rounded-full disabled:opacity-40 ${
              dictation.listening ? "animate-pulse bg-accent text-white" : "text-muted-foreground active:bg-muted"
            }`}
          >
            {dictation.listening ? <Square className="size-4 fill-current" /> : <Mic className="size-5" />}
          </button>
        )}
        <button
          aria-label="Legg til"
          disabled={busy || !text.trim()}
          className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground disabled:opacity-40"
        >
          <ArrowUp className={`size-5 ${busy ? "animate-pulse" : ""}`} />
        </button>
      </form>
      {dictation.listening && (
        <p className="mt-2 px-4 text-sm text-muted-foreground">
          Jeg lytter. Ombestemmer du deg, bare si det («nei, lørdag»). Trykk på firkanten når du er ferdig.
        </p>
      )}
      {dictation.error && <p className="mt-2 px-4 text-sm text-danger">{dictation.error}</p>}
      {dictation.listening && (
        <p className="mt-2 px-4 text-sm text-muted-foreground">
          Jeg lytter. Ombestemmer du deg, bare si det («nei, lørdag»). Trykk på firkanten når du er ferdig.
        </p>
      )}
      {dictation.error && <p className="mt-2 px-4 text-sm text-danger">{dictation.error}</p>}
      {quick.status}
    </div>
  );
}

/** A question after something was done, e.g. "Vil dere endre middagen?" when an evening event is removed. */
function FollowUpDialog({ followUp, busy, onChoose }: { followUp: FollowUp; busy: boolean; onChoose: (valg: FollowUp["valg"][number]) => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label="Spørsmål">
      <div className="w-full max-w-md rounded-t-2xl bg-background p-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] sm:rounded-2xl">
        <p className="text-lg font-medium">{followUp.sporsmal}</p>
        <div className="mt-4 space-y-2">
          {followUp.valg.map((v) => (
            <Button key={v.label} className="w-full" variant={v.tekst || v.lagre ? "primary" : "outline"} disabled={busy} onClick={() => onChoose(v)}>
              {busy && (v.tekst || v.lagre) ? "Jobber …" : v.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
