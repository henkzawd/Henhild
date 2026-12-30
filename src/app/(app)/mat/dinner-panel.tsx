"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Heart, Minus, Plus, Repeat, Salad, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSafeTransition } from "@/components/safe-transition";
import { formatDay } from "@/lib/dates";
import { SIMPLE_DINNERS, type ExtraUse } from "@/lib/menu/leftovers";
import type { SaveAs } from "@/lib/recipes/dish-change";
import { cn } from "@/lib/utils";
import { Sides } from "./sides";
import {
  dinnerAlternatives,
  previewDishChange,
  removeMenuEntry,
  saveDishChange,
  setBigBatch,
  setDinner,
  setPeople,
  type ActionResult,
  type Alternative,
} from "./actions";

export type DayEntry = {
  id: string;
  title: string;
  isRecipe: boolean;
  /** Changed for this evening only already. */
  oneOff: boolean;
  adults: number;
  children: number;
  extraUse: ExtraUse | null;
};

/** done: the panel has nothing more to do. recipeId: the dish is now this version. */
type OnDone = (message: string | null, done: boolean, recipeId?: string) => void;

type Props = {
  date: string;
  entry: DayEntry | null;
  /** The week is ordered, so what a new dinner lacks isn't bought. */
  ordered: boolean;
  ai: boolean;
  /** Open on «Bytt» straight away; otherwise just the three buttons. */
  startOpen?: boolean;
  /** The tab to open on. */
  tab?: Tab;
  /** A recipe is put on the day; what stands beside it can be chosen next. */
  onChosen?: (message: string | null) => void;
  onDone: OnDone;
};

const TABS = [
  ["bytt", "Bytt", Repeat],
  ["tilbehor", "Tilbehør", Salad],
  ["endre", "Endre", Sparkles],
  ["fjern", "Fjern", Trash2],
] as const;
export type Tab = (typeof TABS)[number][0];

const weekday = (date: string) => formatDay(date, { weekday: "long" }).toLowerCase();

/** Everything that can be done with one dinner, without touching the rest of the week. */
export function DinnerPanel({ date, entry, ordered, ai, startOpen = false, tab: first = "bytt", onChosen, onDone }: Props) {
  const [tab, setTab] = useState<Tab | null>(startOpen ? first : null);
  const [busy, start] = useSafeTransition();
  const [addMissing, setAddMissing] = useState(true);

  const act = (fn: () => Promise<ActionResult & { recipeId?: string }>, done: boolean) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return onDone(res.error, false);
      if (done && !startOpen) setTab(null);
      onDone(res.message || null, done, res.recipeId);
    });
  /** Another dish: like at the counter, the question of something beside it comes right after. */
  const choose = (choice: { recipeId: string } | { title: string }) => {
    const fn = () => setDinner(date, choice, ordered ? addMissing : undefined);
    if (!("recipeId" in choice) || !onChosen) return act(fn, true);
    start(async () => {
      const res = await fn();
      if (!res.ok) return onDone(res.error, false);
      if (startOpen) setTab("tilbehor");
      onChosen(res.message || null);
    });
  };
  const missing = ordered && (
    <label className="flex items-start gap-3 rounded-md border border-border bg-surface p-3">
      <input type="checkbox" checked={addMissing} onChange={(e) => setAddMissing(e.target.checked)} className="mt-0.5 size-5 accent-primary" />
      <span>Uka er alt bestilt. Legg det som mangler, på handlelisten</span>
    </label>
  );

  return (
    <div className="space-y-4 text-sm" aria-busy={busy}>
      {entry && (
        <div className="grid grid-cols-4 gap-2">
          {TABS.map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => setTab(tab === key && !startOpen ? null : key)}
              className={cn(
                "flex h-14 flex-col items-center justify-center gap-1 rounded-md border bg-surface text-xs",
                tab === key ? "border-foreground font-medium" : "border-border text-muted-foreground",
              )}
            >
              <Icon className="size-4" aria-hidden />
              {label}
            </button>
          ))}
        </div>
      )}

      {(tab === "bytt" || (!entry && startOpen)) && (
        <>
          {missing}
          <Swap date={date} ordered={ordered} hasDinner={!!entry} busy={busy} onPick={choose} />
        </>
      )}

      {tab === "tilbehor" && entry && (
        <>
          <p className="font-medium">Noe ved siden av {entry.title}?</p>
          {missing}
          <Sides key={entry.id + entry.title} entryId={entry.id} addMissing={ordered ? addMissing : undefined} />
          {startOpen && (
            <Button size="sm" className="w-full" onClick={() => onDone(null, true)}>
              Ferdig
            </Button>
          )}
        </>
      )}

      {tab === "endre" && entry && (
        <>
          {entry.isRecipe && ai && (
            <ChangeDish
              entry={entry}
              busy={busy}
              missing={missing}
              onSave={(change, saveAs) => act(() => saveDishChange(entry.id, change, saveAs, ordered ? addMissing : undefined), true)}
            />
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Stepper label="Voksne" value={entry.adults} min={entry.children ? 0 : 1} disabled={busy} onChange={(n) => act(() => setPeople([entry.id], n, entry.children), false)} />
            <Stepper label="Barn" value={entry.children} min={entry.adults ? 0 : 1} disabled={busy} onChange={(n) => act(() => setPeople([entry.id], entry.adults, n), false)} />
          </div>
          {entry.isRecipe && (
            <div>
              <p className="mb-2 font-medium">Lag stor porsjon, resten blir</p>
              <div className="flex gap-2" role="radiogroup" aria-label="Hva resten blir">
                {USES.map(([use, label]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={entry.extraUse === use}
                    disabled={busy}
                    onClick={() => act(() => setBigBatch(entry.id, use), false)}
                    className={cn("h-10 flex-1 rounded-md border text-xs", entry.extraUse === use ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface")}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {tab === "fjern" && entry && (
        <div className="space-y-3">
          <p>
            Ta bort {entry.title} {weekday(date)}? Resten av uka blir som den er.
          </p>
          <Button variant="danger" size="sm" className="w-full" disabled={busy} onClick={() => act(() => removeMenuEntry(entry.id), true)}>
            {busy ? "Fjerner …" : "Ja, fjern middagen"}
          </Button>
        </div>
      )}
    </div>
  );
}

const USES: [ExtraUse | null, string][] = [
  [null, "Nei"],
  ["middag", "Middag til"],
  ["matpakke", "Matpakke"],
  ["fryser", "Fryser"],
];

const EVENTS = ["Takeaway", "Vi spiser ute", "Middag hos andre"];
const STEP = 5;

/** Another recipe, something easy, or something that isn't cooking at all. */
function Swap({ date, ordered, hasDinner, busy, onPick }: { date: string; ordered: boolean; hasDinner: boolean; busy: boolean; onPick: (choice: { recipeId: string } | { title: string }) => void }) {
  const [options, setOptions] = useState<Alternative[] | null>(null);
  const [count, setCount] = useState(STEP);
  const [picked, setPicked] = useState<string | null>(null);
  const [own, setOwn] = useState("");

  useEffect(() => {
    let live = true;
    dinnerAlternatives(date).then(
      (r) => live && setOptions(r),
      () => live && setOptions([]),
    );
    return () => {
      live = false;
    };
  }, [date]);

  return (
    <>
      <div>
        <p className="font-medium">Andre oppskrifter</p>
        <p className="mb-2 text-xs text-muted-foreground">De som passer best med det dere ellers kjøper denne uka, står øverst.</p>
        {options === null ? (
          <p className="text-muted-foreground">Ser etter noe som passer …</p>
        ) : options.length === 0 ? (
          <p className="text-muted-foreground">Fant ingen oppskrifter som passer.</p>
        ) : (
          <ul className="space-y-2">
            {options.slice(0, count).map((o) => (
              <li key={o.id} className={cn("rounded-md border bg-surface", picked === o.id ? "border-foreground" : "border-border")}>
                <button type="button" aria-expanded={picked === o.id} onClick={() => setPicked(picked === o.id ? null : o.id)} className="block min-h-11 w-full rounded-md px-3 py-2 text-left active:bg-muted">
                  <span className="flex items-center justify-between gap-3">
                    <span className="font-medium">{o.title}</span>
                    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                      {o.favorite && <Heart className="size-3.5 fill-accent text-accent" aria-label="Favoritt" />}
                      {[o.rating !== null ? `★ ${o.rating.toLocaleString("nb-NO", { maximumFractionDigits: 1 })}` : null, o.minutes ? `${o.minutes} min` : null].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {o.shared > 0 ? `${o.shared} av ${o.total} råvarer er alt i planen` : "Ingen råvarer felles med resten av uka"}
                  </span>
                  {o.sameKind && (
                    <span className="mt-1 inline-block rounded-full bg-muted px-2 py-0.5 text-xs">
                      {o.sameKind.kind} også {weekday(o.sameKind.date)}
                    </span>
                  )}
                </button>
                {picked === o.id && (
                  <div className="space-y-3 border-t border-border px-3 py-3">
                    <p>
                      {o.extra.length ? `Må kjøpes i tillegg: ${o.extra.join(", ").toLowerCase()}.` : "Dere trenger ingen nye råvarer."}
                      {ordered && " Det kan også trengs mer av noe dere alt har bestilt."}
                    </p>
                    {o.losesBatch && <p className="text-muted-foreground">Denne lages ikke i stor porsjon, så resten dere hadde planlagt, faller bort.</p>}
                    <div className="flex items-center gap-4">
                      <Button size="sm" className="flex-1" disabled={busy} onClick={() => onPick({ recipeId: o.id })}>
                        {busy ? "Lagrer …" : hasDinner ? "Bytt til denne" : "Velg denne"}
                      </Button>
                      <Link href={`/mat/oppskrifter/${o.id}`} className="py-1 text-muted-foreground underline">
                        Se oppskriften
                      </Link>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2 flex gap-4 text-muted-foreground">
          {options && options.length > count && (
            <button type="button" className="py-1 underline" onClick={() => setCount(count + STEP)}>
              Vis flere
            </button>
          )}
          <Link href="/mat/oppskrifter" className="py-1 underline">
            Alle oppskrifter
          </Link>
        </div>
      </div>

      <div>
        <p className="mb-2 font-medium">Enkel ferdigmiddag</p>
        <Chips items={SIMPLE_DINNERS.map((d) => [d.title.split(/ \(| og |, | med /)[0], d.title])} busy={busy} onPick={(title) => onPick({ title })} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (own.trim()) onPick({ title: own.trim() });
        }}
      >
        <p className="mb-2 font-medium">Noe annet den dagen</p>
        <Chips items={EVENTS.map((e) => [e, e])} busy={busy} onPick={(title) => onPick({ title })} />
        <div className="mt-2 flex gap-2">
          <input
            value={own}
            onChange={(e) => setOwn(e.target.value)}
            maxLength={120}
            aria-label="Skriv hva dere skal"
            placeholder="F.eks. middag hos besteforeldre"
            className="h-10 min-w-0 flex-1 rounded-md border border-border bg-surface px-3 text-base"
          />
          <Button size="sm" variant="outline" disabled={busy || !own.trim()}>
            Legg inn
          </Button>
        </div>
      </form>
    </>
  );
}

function Chips({ items, busy, onPick }: { items: [label: string, title: string][]; busy: boolean; onPick: (title: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map(([label, title]) => (
        <button key={title} type="button" disabled={busy} onClick={() => onPick(title)} className="min-h-9 rounded-full border border-border bg-surface px-3 py-1.5 disabled:opacity-60">
          {label}
        </button>
      ))}
    </div>
  );
}

type Proposal = Extract<Awaited<ReturnType<typeof previewDishChange>>, { ok: true }>;

/** "Gjøre endringer?": written in plain words, shown before anything is saved. */
function ChangeDish({ entry, busy, missing, onSave }: { entry: DayEntry; busy: boolean; missing: React.ReactNode; onSave: (change: Proposal["change"], saveAs: SaveAs) => void }) {
  const [wish, setWish] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveAs, setSaveAs] = useState<SaveAs>("denne");
  const [asking, ask] = useSafeTransition();

  if (proposal) {
    const { title, renamed, note, diff, steps, stepsChanged, minutes } = proposal.preview;
    const choices: [SaveAs, string, string][] = [
      ["denne", "Bare denne gangen", entry.oneOff ? "Middagen er alt endret for denne gangen" : "Oppskriften blir som før"],
      ["ny", "Lagre som ny oppskrift", "Den gamle blir også liggende"],
      ...(entry.oneOff ? [] : [["endre", "Endre nåværende oppskrift", "Gjelder også neste gang. Kan angres på oppskriften"] as [SaveAs, string, string]]),
    ];
    return (
      <div className="space-y-4 rounded-md border border-border bg-surface p-3">
        <div>
          <p className="text-base font-medium">{title}</p>
          <p className="text-muted-foreground">
            {renamed ? `I stedet for ${entry.title}. ` : ""}
            {note}
            {minutes ? ` (${minutes} min)` : ""}
          </p>
        </div>
        <dl className="space-y-2">
          <DiffLine label="Inn" items={diff.added} />
          <DiffLine label="Ut" items={diff.removed} />
          <DiffLine label="Ny mengde" items={diff.amounts} />
        </dl>
        {stepsChanged && (
          <details>
            <summary className="cursor-pointer underline">Se fremgangsmåten</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              {steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </details>
        )}
        <fieldset className="space-y-2">
          <legend className="mb-2 font-medium">Hvordan skal det lagres?</legend>
          {choices.map(([key, label, hint]) => (
            <label key={key} className={cn("flex min-h-11 items-start gap-3 rounded-md border p-3", saveAs === key ? "border-foreground" : "border-border")}>
              <input type="radio" name={`lagre-${entry.id}`} checked={saveAs === key} onChange={() => setSaveAs(key)} className="mt-0.5 size-4 accent-primary" />
              <span>
                {label}
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {missing}
        <div className="flex gap-2">
          <Button size="sm" variant="outline" className="flex-1" disabled={busy} onClick={() => setProposal(null)}>
            Tilbake
          </Button>
          <Button size="sm" className="flex-1" disabled={busy} onClick={() => onSave(proposal.change, saveAs)}>
            {busy ? "Lagrer …" : "Lagre endringen"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        ask(async () => {
          const res = await previewDishChange(entry.id, wish);
          if (res.ok) setProposal(res);
          else setError(res.error);
        });
      }}
    >
      <label className="mb-2 block font-medium" htmlFor={`endring-${entry.id}`}>
        Gjøre endringer?
      </label>
      <textarea
        id={`endring-${entry.id}`}
        value={wish}
        onChange={(e) => setWish(e.target.value)}
        maxLength={500}
        rows={2}
        disabled={asking}
        placeholder="F.eks. «med kjøttdeig i stedet for bønner» eller «uten chili»"
        className="w-full rounded-md border border-border bg-surface px-3 py-2 text-base"
      />
      <Button size="sm" className="mt-2 w-full" disabled={asking || busy || !wish.trim()}>
        {asking ? "Claude endrer retten …" : "Vis endringen"}
      </Button>
      {error && (
        <p role="alert" className="mt-2">
          {error}
        </p>
      )}
    </form>
  );
}

function DiffLine({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div className="flex gap-3">
      <dt className="w-20 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1">{items.join(", ")}</dd>
    </div>
  );
}

export function Stepper({ label, value, min = 0, disabled, onChange }: { label: string; value: number; min?: number; disabled?: boolean; onChange: (n: number) => void }) {
  return (
    <span className="flex items-center gap-1">
      <span className="mr-1">{label}</span>
      <button type="button" aria-label={`Færre ${label.toLowerCase()}`} disabled={disabled || value <= min} onClick={() => onChange(value - 1)} className="grid size-10 place-items-center rounded-full border border-border bg-surface disabled:opacity-40">
        <Minus className="size-4" />
      </button>
      <span className="w-6 text-center tabular-nums">{value}</span>
      <button type="button" aria-label={`Flere ${label.toLowerCase()}`} disabled={disabled || value >= 30} onClick={() => onChange(value + 1)} className="grid size-10 place-items-center rounded-full border border-border bg-surface disabled:opacity-40">
        <Plus className="size-4" />
      </button>
    </span>
  );
}
