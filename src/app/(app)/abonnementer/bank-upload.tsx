"use client";

import { useState } from "react";
import { FileUp, Plus, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDay } from "@/lib/dates";
import { BILLING_LABELS, kr } from "@/lib/subscriptions";
import type { BankAnalysis, SubscriptionCandidate } from "@/lib/ai/bank";
import { addCandidate, deleteBankImports, uploadBankFile } from "./actions";
import type { ShopQuestion } from "@/lib/ai/shops";
import { useSafeTransition } from "@/components/safe-transition";
import { ShopQuestions } from "../budsjett/shop-questions";

type Latest = { filename: string | null; transactions: number; from: string; to: string; analysis: BankAnalysis } | null;

export function BankUpload({ latest, known }: { latest: Latest; known: string[] }) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [questions, setQuestions] = useState<ShopQuestion[]>([]);
  const [busy, start] = useSafeTransition();
  const a = latest?.analysis;
  const candidates = (a?.subscriptions ?? []).filter((c) => !known.includes(c.name.toLowerCase()) && !added.includes(c.name));

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-medium">Finn abonnementer i kontoutskriften</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Last opp en kontoutskrift, så finner {a?.by === "app" || !a ? "appen" : "Claude"} faste trekk og det dere ofte bruker
          penger på. Selve filen lagres ikke, bare oppsummeringen.
        </p>
      </div>

      <form
        className="rounded-lg border border-border bg-surface p-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          setMessage(null);
          start(async () => {
            const res = await uploadBankFile(form);
            setMessage(res.ok ? { ok: true, text: res.message ?? "Ferdig." } : { ok: false, text: res.error });
            if (res.ok && res.questions?.length) setQuestions(res.questions);
          });
        }}
      >
        <input
          name="file"
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          required
          className="block w-full text-sm file:mr-3 file:h-10 file:rounded-md file:border-0 file:bg-muted file:px-4 file:text-foreground"
        />
        <Button className="mt-3 w-full" disabled={busy}>
          <FileUp /> {busy ? "Leser filen (inntil et minutt) …" : "Last opp og analyser"}
        </Button>
        {message && <p className={`mt-2 text-sm ${message.ok ? "text-muted-foreground" : "text-danger"}`}>{message.text}</p>}
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-muted-foreground">Slik laster du ned kontoutskriften</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Logg inn i nettbanken på en datamaskin.</li>
            <li>Åpne kontoen dere bruker mest, og gå til transaksjoner eller kontoutskrift.</li>
            <li>Velg de siste 6–12 månedene.</li>
            <li>Velg «Last ned» eller «Eksporter», og velg CSV (noen banker kaller det «regneark» eller «Excel/CSV»).</li>
            <li>Last opp filen her. Gjenta gjerne for et kredittkort eller den andres konto.</li>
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

      {latest && a && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4 text-sm">
            <p className="flex items-center gap-2 font-medium">
              {a.by === "claude" && <Sparkles className="size-4 text-accent" />} Siste gjennomgang
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {latest.transactions} transaksjoner, {formatDay(latest.from, { day: "numeric", month: "short", year: "numeric" })} –{" "}
              {formatDay(latest.to, { day: "numeric", month: "short", year: "numeric" })}
            </p>
            <p className="mt-3">{a.summary}</p>
          </div>

          {candidates.length > 0 && (
            <div>
              <h3 className="mb-2 font-medium">Mulige abonnementer</h3>
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
                {candidates.map((c) => (
                  <Candidate key={c.name} c={c} onAdded={() => setAdded((x) => [...x, c.name])} />
                ))}
              </ul>
            </div>
          )}

          {a.frequent.length > 0 && (
            <div>
              <h3 className="mb-2 font-medium">Dette bruker dere ofte penger på</h3>
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
                {a.frequent.map((f) => (
                  <li key={f.name} className="px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-medium">{f.name}</span>
                      <span className="shrink-0 tabular-nums">{kr(f.per_month_nok)}/mnd</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {f.count} ganger, {kr(f.total_nok)} totalt{f.comment ? ` · ${f.comment}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <button className="text-sm text-muted-foreground underline" disabled={busy} onClick={() => start(async () => void (await deleteBankImports()))}>
            Slett gjennomgangen
          </button>
        </div>
      )}
    </section>
  );
}

function Candidate({ c, onAdded }: { c: SubscriptionCandidate; onAdded: () => void }) {
  const [busy, start] = useSafeTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{c.name}</span>
        <span className="block text-xs text-muted-foreground">
          {kr(c.amount_nok)} {BILLING_LABELS[c.billing] ?? ""}
          {c.confidence !== "høy" ? " · usikker" : ""}
          {c.comment ? ` · ${c.comment}` : ""}
        </span>
        {error && <span className="block text-xs text-danger">{error}</span>}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const res = await addCandidate(c);
            if (res.ok) onAdded();
            else setError(res.error);
          })
        }
      >
        <Plus /> Legg til
      </Button>
    </li>
  );
}
