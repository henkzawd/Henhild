"use client";

import { useState } from "react";
import { QuestionDialog } from "@/components/question-dialog";
import type { ShopQuestion } from "@/lib/ai/shops";
import { useSafeTransition } from "@/components/safe-transition";
import { answerShopQuestions } from "./shop-actions";

/** Claude's questions about shops in the bank file, e.g. «Hva kjøper dere vanligvis hos Godt Brød?». */
export function ShopQuestions({ questions, onDone }: { questions: ShopQuestion[]; onDone: (message: string | null) => void }) {
  const [busy, start] = useSafeTransition();
  const [error, setError] = useState<string | null>(null);
  if (!questions.length) return null;
  const send = (svar: string[]) =>
    start(async () => {
      const res = await answerShopQuestions(questions.map((q, i) => ({ ...q, svar: svar[i] ?? "" })));
      if (!res.ok) return setError(res.error);
      onDone(res.message);
    });

  return (
    <>
      <QuestionDialog
        title="Hjelp appen å lære"
        submitLabel="Lagre svarene"
        busyLabel="Lagrer …"
        emptyAnswer=""
        questions={questions}
        busy={busy}
        onClose={() => send([])}
        onAnswer={(answers) => send(answers.map((a) => a.svar))}
      />
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
    </>
  );
}
