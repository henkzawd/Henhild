"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { mergeDictation } from "@/lib/dictation";

// The browser's speech recogniser (Chrome, Safari). Not in TypeScript's built-in types.
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
type RecognitionClass = new () => Recognition;

const noop = () => () => {};

function recognitionClass(): RecognitionClass | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Talk into a text box: the words appear as you speak, after what was already written.
 * `onText` gets the whole box each time, so the field can be edited as usual afterwards.
 */
export function useDictation(onText: (text: string) => void) {
  const supported = useSyncExternalStore(
    noop,
    () => !!recognitionClass(),
    () => false,
  );
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const onTextRef = useRef(onText);
  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);
  useEffect(() => () => rec.current?.abort(), []);

  const stop = useCallback(() => rec.current?.stop(), []);

  const start = useCallback((current: string) => {
    const Class = recognitionClass();
    if (!Class) return;
    rec.current?.abort();
    const r = new Class();
    r.lang = "nb-NO";
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      const pieces = Array.from(e.results, (res) => res[0]?.transcript ?? "");
      onTextRef.current(mergeDictation(current, pieces));
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") setError("Appen får ikke bruke mikrofonen. Gi tilgang i innstillingene på telefonen.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError("Fikk ikke med meg det. Prøv igjen.");
    };
    r.onend = () => {
      setListening(false);
      rec.current = null;
    };
    rec.current = r;
    setError(null);
    try {
      r.start();
      setListening(true);
    } catch {
      setError("Kunne ikke starte mikrofonen.");
    }
  }, []);

  return { supported, listening, error, start, stop };
}
