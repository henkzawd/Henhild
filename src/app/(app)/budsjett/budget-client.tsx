"use client";

import { useState } from "react";
import { FileUp, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BudgetAdvice } from "@/lib/ai/budget";
import type { BudgetSettings } from "@/lib/budget/server";
import { askBudgetAdvice, deleteAllTransactions, saveBudgetSettings, setMerchantCategory, uploadBudgetFiles } from "./actions";
import type { ShopQuestion } from "@/lib/ai/shops";
import { useSafeTransition } from "@/components/safe-transition";
import { shopQuestionsFromBudget } from "./shop-actions";
import { ShopQuestions } from "./shop-questions";

const kr = (n: number) => `${Math.round(n).toLocaleString("nb-NO")} kr`;
type Msg = { ok: boolean; text: string } | null;

function Message({ message }: { message: Msg }) {
  if (!message) return null;
  return <p className={`mt-2 text-sm ${message.ok ? "text-muted-foreground" : "text-danger"}`}>{message.text}</p>;
}

export function UploadBudgetFiles() {
  const [message, setMessage] = useState<Msg>(null);
  const [questions, setQuestions] = useState<ShopQuestion[]>([]);
  const [busy, start] = useSafeTransition();
  return (
    <>
    <form
      className="rounded-lg border border-border bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const el = e.currentTarget;
        setMessage(null);
        start(async () => {
          const res = await uploadBudgetFiles(form);
          setMessage(res.ok ? { ok: true, text: res.message ?? "Ferdig." } : { ok: false, text: res.error });
          if (!res.ok) return;
          el.reset();
          // Claude may want to ask what they buy in shops it hasn't seen before.
          setQuestions(await shopQuestionsFromBudget().catch(() => []));
        });
      }}
    >
      <h2 className="font-medium">Last opp kontoutskrifter</h2>
      <p className="mt-1 text-muted-foreground">
        CSV fra nettbanken. Velg gjerne flere filer (flere måneder, kredittkort, begges kontoer). Det som er lastet opp før, telles ikke
        dobbelt. Transaksjonene lagres i appen så dere kan se måned for måned, og kan slettes når dere vil.
      </p>
      <input
        name="files"
        type="file"
        multiple
        accept=".csv,.txt,text/csv,text/plain"
        required
        className="mt-3 block w-full text-sm file:mr-3 file:h-10 file:rounded-md file:border-0 file:bg-muted file:px-4 file:text-foreground"
      />
      <Button className="mt-3 w-full" disabled={busy}>
        <FileUp /> {busy ? "Leser og ser etter butikker …" : "Last opp"}
      </Button>
      <Message message={message} />
      <details className="mt-3">
        <summary className="cursor-pointer text-muted-foreground">Slik laster du ned kontoutskriften</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>Logg inn i nettbanken på en datamaskin.</li>
          <li>Åpne kontoen og gå til transaksjoner eller kontoutskrift.</li>
          <li>Velg periode, for eksempel de siste 3–12 månedene.</li>
          <li>Velg «Last ned» eller «Eksporter», og velg CSV.</li>
        </ol>
      </details>
    </form>
    <ShopQuestions
      questions={questions}
      onDone={(text) => {
        setQuestions([]);
        if (text) setMessage({ ok: true, text });
      }}
    />
    </>
  );
}

export function BudgetSettingsForm({ settings, categories }: { settings: BudgetSettings; categories: string[] }) {
  const [message, setMessage] = useState<Msg>(null);
  const [busy, start] = useSafeTransition();
  const empty = settings.income_nok === null && settings.savings_goal_nok === null;
  return (
    <details className="rounded-lg border border-border bg-surface p-4" open={empty}>
      <summary className="cursor-pointer font-medium">Inntekt, sparemål og grenser</summary>
      <form
        className="mt-3 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          start(async () => {
            const res = await saveBudgetSettings(form);
            setMessage(res.ok ? { ok: true, text: res.message ?? "Lagret." } : { ok: false, text: res.error });
          });
        }}
      >
        <label className="block">
          <span className="text-muted-foreground">Omtrent hva dere får utbetalt til sammen per måned (etter skatt)</span>
          <Input name="income" inputMode="numeric" defaultValue={settings.income_nok ?? ""} placeholder="F.eks. 75000" />
        </label>
        <label className="block">
          <span className="text-muted-foreground">Hvor mye dere vil ha igjen hver måned</span>
          <Input name="goal" inputMode="numeric" defaultValue={settings.savings_goal_nok ?? ""} placeholder="F.eks. 8000" />
        </label>
        <p className="pt-2 text-muted-foreground">Grense per måned (la stå tom for ingen grense):</p>
        <div className="grid grid-cols-2 gap-2">
          {categories.map((c) => (
            <label key={c} className="block">
              <span className="text-xs text-muted-foreground">{c}</span>
              <Input name={`limit:${c}`} inputMode="numeric" defaultValue={settings.limits[c] ?? ""} />
            </label>
          ))}
        </div>
        <Button className="w-full" disabled={busy}>
          {busy ? "Lagrer …" : "Lagre"}
        </Button>
        <Message message={message} />
      </form>
    </details>
  );
}

export function CategoryPicker({ merchantKey, categories }: { merchantKey: string; categories: string[] }) {
  const [busy, start] = useSafeTransition();
  return (
    <select
      aria-label="Kategori"
      defaultValue="Annet"
      disabled={busy}
      className="h-9 max-w-[45%] rounded-md border border-border bg-surface px-2 text-sm"
      onChange={(e) => {
        const value = e.target.value;
        start(async () => {
          await setMerchantCategory(merchantKey, value);
        });
      }}
    >
      {categories.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </select>
  );
}

export function AdvicePanel() {
  const [question, setQuestion] = useState("");
  const [advice, setAdvice] = useState<BudgetAdvice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useSafeTransition();
  return (
    <section className="rounded-lg border border-border bg-surface p-4">
      <h2 className="flex items-center gap-2 font-medium">
        <Sparkles className="size-4 text-accent" /> Råd fra Claude
      </h2>
      <form
        className="mt-2 space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            const res = await askBudgetAdvice(question);
            if (res.ok) setAdvice(res.advice);
            else setError(res.error);
          });
        }}
      >
        <Input
          placeholder="Spørsmål? F.eks. «Hvor kan vi spare 3000 i måneden?» (valgfritt)"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <Button className="w-full" variant="accent" disabled={busy}>
          <Sparkles /> {busy ? "Claude ser på tallene (inntil et minutt) …" : "Gi meg råd"}
        </Button>
      </form>
      {error && <p className="mt-2 text-danger">{error}</p>}
      {advice && (
        <div className="mt-4 space-y-3">
          <p>{advice.oppsummering}</p>
          {advice.svar && <p className="rounded-md bg-muted p-3">{advice.svar}</p>}
          <ol className="space-y-3">
            {advice.tiltak.map((t, i) => (
              <li key={t.tiltak} className="flex gap-3">
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-medium">{i + 1}</span>
                <div>
                  <p className="font-medium">{t.tiltak}</p>
                  <p className="text-muted-foreground">
                    Ca. {kr(t.sparer_per_maned)} i måneden · {t.innsats} · {t.begrunnelse}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

export function DeleteTransactions({ count }: { count: number }) {
  const [busy, start] = useSafeTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="w-full text-muted-foreground"
      disabled={busy}
      onClick={() => {
        if (!confirm(`Slette alle ${count} transaksjoner? Innstillingene beholdes.`)) return;
        start(async () => {
          await deleteAllTransactions();
        });
      }}
    >
      <Trash2 /> Slett alle opplastede transaksjoner
    </Button>
  );
}
