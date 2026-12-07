"use client";

import { useState, useTransition } from "react";
import { CalendarPlus, Check, ChefHat, Clock, ExternalLink, Flag, Minus, Plus, ShoppingBasket, Star, Utensils } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Stars } from "@/components/stars";
import { ODA_FAVORITE_TAG, type Ingredient, type Recipe, type RecipeStats } from "@/lib/recipes/types";
import {
  DEFAULT_ADULTS,
  DEFAULT_CHILDREN,
  describePortions,
  formatQuantity,
  scaleFactor,
  scaleQuantity,
} from "@/lib/recipes/servings";
import { cn } from "@/lib/utils";
import { describeTime, DIFFICULTY_LABELS } from "@/lib/recipes/time";
import { addToMenu, archiveRecipe, logMeal, setPriority, type ActionResult } from "../../actions";
import { addRecipeToShoppingList } from "../../../handleliste/actions";
import { CookMode } from "./cook-mode";

type Props = {
  recipe: Recipe;
  ingredients: Ingredient[];
  stats: RecipeStats | null;
  days: { date: string; label: string }[];
};

export function RecipeView({ recipe, ingredients, stats, days }: Props) {
  const [adults, setAdults] = useState(DEFAULT_ADULTS);
  const [children, setChildren] = useState(DEFAULT_CHILDREN);
  const [choice, setChoice] = useState<Record<string, number>>({});
  const [panel, setPanel] = useState<null | "rate" | "plan">(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [cooking, setCooking] = useState(false);
  const time = describeTime(recipe.total_minutes, recipe.active_minutes);
  const factor = scaleFactor(Number(recipe.base_servings), adults, children);

  const required = ingredients.filter((i) => !i.optional);
  const optional = ingredients.filter((i) => i.optional);

  function run(action: () => Promise<ActionResult>) {
    startTransition(async () => {
      const res = await action();
      setMessage(res.ok ? (res.message ?? "Lagret") : res.error);
      if (res.ok) setPanel(null);
    });
  }

  function renderIngredient(i: Ingredient) {
    const idx = choice[i.id] ?? -1;
    const alt = idx >= 0 ? i.alternatives[idx] : null;
    const name = alt?.name ?? i.name;
    const qty = alt ? (alt.quantity ?? null) : i.quantity;
    const unit = alt ? (alt.unit ?? null) : i.unit;
    const note = alt?.note ?? i.note;
    return (
      <li key={i.id} className="flex items-baseline gap-3 px-4 py-3">
        <span className="w-20 shrink-0 text-right tabular-nums text-muted-foreground">
          {formatQuantity(scaleQuantity(qty, factor, unit), unit)}
        </span>
        <span className="min-w-0 flex-1">
          {i.alternatives.length > 0 ? (
            <select
              aria-label={`Velg variant av ${i.name}`}
              value={idx}
              onChange={(e) => setChoice({ ...choice, [i.id]: Number(e.target.value) })}
              className="-ml-1 max-w-full rounded-sm bg-transparent px-1 underline decoration-dotted underline-offset-4"
            >
              <option value={-1}>{i.name}</option>
              {i.alternatives.map((a, n) => (
                <option key={n} value={n}>
                  {a.name}
                </option>
              ))}
            </select>
          ) : (
            name
          )}
          {note && <span className="block text-sm text-muted-foreground">{note}</span>}
        </span>
      </li>
    );
  }

  return (
    <article className="px-5 pb-8">
      <h2 className="text-2xl font-medium leading-tight">{recipe.title}</h2>
      {recipe.description && <p className="mt-2 text-muted-foreground">{recipe.description}</p>}
      <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {recipe.total_minutes && (
          <span className="inline-flex items-center gap-1">
            <Clock className="size-4" /> {recipe.total_minutes} min
          </span>
        )}
        {recipe.difficulty && <span>{DIFFICULTY_LABELS[recipe.difficulty]}</span>}
        <Stars value={stats?.avg_rating ?? null} />
        {(stats?.times_cooked ?? 0) > 0 && <span>Laget {stats!.times_cooked} ganger</span>}
        {recipe.tags?.includes(ODA_FAVORITE_TAG) && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-foreground">Oda-favoritt</span>
        )}
        {recipe.priority === "next_week" && (
          <span className="inline-flex items-center gap-1 text-accent">
            <Flag className="size-4" /> Prioritert neste uke
          </span>
        )}
      </p>

      {time?.active != null && (
        <div className="mt-4 rounded-lg border border-border bg-surface p-3 text-sm">
          <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
            <div className="bg-primary" style={{ width: `${(time.active / time.total) * 100}%` }} />
          </div>
          <p className="mt-2 flex flex-wrap justify-between gap-x-3">
            <span>
              <span className="font-medium">{time.active} min aktiv</span>
              {time.waiting ? <span className="text-muted-foreground"> · {time.waiting} min venting</span> : null}
            </span>
            <span className="text-muted-foreground">{time.label}</span>
          </p>
        </div>
      )}

      {/* Actions */}
      <div className="mt-5 grid grid-cols-3 gap-2">
        <ActionButton icon={<Utensils />} label="Vi lagde den" active={panel === "rate"} onClick={() => setPanel(panel === "rate" ? null : "rate")} />
        <ActionButton icon={<CalendarPlus />} label="Planlegg" active={panel === "plan"} onClick={() => setPanel(panel === "plan" ? null : "plan")} />
        <ActionButton
          icon={<Flag />}
          label={recipe.priority === "next_week" ? "Prioritert" : "Neste uke"}
          active={recipe.priority === "next_week"}
          onClick={() => run(() => setPriority(recipe.id, recipe.priority !== "next_week"))}
        />
      </div>

      <Button
        variant="outline"
        className="mt-2 w-full"
        disabled={pending}
        onClick={() => run(() => addRecipeToShoppingList(recipe.id, adults, children, choice))}
      >
        <ShoppingBasket /> Handle inn nå
      </Button>

      {panel === "rate" && <RatePanel pending={pending} onSave={(r, c) => run(() => logMeal(recipe.id, r, c))} />}
      {panel === "plan" && (
        <div className="mt-3 rounded-lg border border-border bg-surface p-3">
          <p className="mb-2 px-1 text-sm text-muted-foreground">Hvilken dag?</p>
          <div className="grid grid-cols-2 gap-2">
            {days.map((d) => (
              <Button key={d.date} variant="secondary" size="sm" disabled={pending} onClick={() => run(() => addToMenu(recipe.id, d.date))}>
                {d.label}
              </Button>
            ))}
          </div>
        </div>
      )}
      {message && (
        <p role="status" className="mt-3 flex items-center gap-2 text-sm">
          <Check className="size-4 text-success" /> {message}
        </p>
      )}

      {/* Portions */}
      <section className="mt-8">
        <h3 className="mb-3 text-lg font-medium">Ingredienser</h3>
        <div className="mb-3 flex items-center justify-between rounded-lg border border-border bg-surface px-4 py-2">
          <span className="text-sm text-muted-foreground">{describePortions(adults, children)}</span>
          <div className="flex gap-4">
            <Stepper label="Voksne" value={adults} min={1} onChange={setAdults} />
            <Stepper label="Barn" value={children} min={0} onChange={setChildren} />
          </div>
        </div>
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          {required.map(renderIngredient)}
        </ul>
        {optional.length > 0 && (
          <>
            <p className="mb-1 mt-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Valgfritt – det lille ekstra
            </p>
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-dashed border-border">
              {optional.map(renderIngredient)}
            </ul>
          </>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          Trykk på en understreket ingrediens for å velge et alternativ.
        </p>
      </section>

      {recipe.steps.length > 0 && (
        <section className="mt-8">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-lg font-medium">Slik gjør du</h3>
            <Button size="sm" onClick={() => setCooking(true)}>
              <ChefHat /> Start matlaging
            </Button>
          </div>
          <ol className="space-y-4">
            {recipe.steps.map((s, n) => (
              <li key={n} className="flex gap-4">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-sm tabular-nums">
                  {n + 1}
                </span>
                <p className="pt-0.5 leading-relaxed">{s}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      {cooking && (
        <CookMode
          title={recipe.title}
          portions={describePortions(adults, children)}
          steps={recipe.steps}
          ingredients={ingredients.map((i) => {
            const idx = choice[i.id] ?? -1;
            const alt = idx >= 0 ? i.alternatives[idx] : null;
            const qty = alt ? (alt.quantity ?? null) : i.quantity;
            const unit = alt ? (alt.unit ?? null) : i.unit;
            return { id: i.id, amount: formatQuantity(scaleQuantity(qty, factor, unit), unit), name: alt?.name ?? i.name, optional: i.optional };
          })}
          onClose={() => setCooking(false)}
        />
      )}

      <footer className="mt-10 space-y-4 border-t border-border pt-5 text-sm text-muted-foreground">
        {recipe.source_url ? (
          <a href={recipe.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
            Original hos {recipe.source_name ?? "kilden"} <ExternalLink className="size-3.5" />
          </a>
        ) : (
          recipe.source_name && <p>Kilde: {recipe.source_name}</p>
        )}
        <RemoveRecipe id={recipe.id} title={recipe.title} />
      </footer>
    </article>
  );
}

/** Asks first, so a recipe isn't removed by a slip of the finger. */
function RemoveRecipe({ id, title }: { id: string; title: string }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="text-danger underline" onClick={() => setAsking(true)}>
        Fjern oppskriften
      </button>
    );
  }
  return (
    <div role="alertdialog" aria-label="Fjern oppskriften" className="rounded-lg border border-danger/40 bg-surface p-4 text-foreground">
      <p className="font-medium">Er du sikker på at du vil fjerne «{title}»?</p>
      <p className="mt-1 text-muted-foreground">Den forsvinner fra oppskriftene og fra forslagene. Du kan hente den tilbake nederst under Oppskrifter.</p>
      <div className="mt-3 flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={() => setAsking(false)}>
          Avbryt
        </Button>
        <form action={archiveRecipe.bind(null, id)} className="flex-1">
          <Button variant="danger" className="w-full">
            Ja, fjern
          </Button>
        </form>
      </div>
    </div>
  );
}

function ActionButton({ icon, label, active, onClick }: { icon: React.ReactNode; label: string; active?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex h-16 flex-col items-center justify-center gap-1 rounded-md border text-xs transition-colors [&_svg]:size-5",
        active ? "border-foreground bg-surface font-medium" : "border-border bg-surface text-muted-foreground",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function Stepper({ label, value, min, onChange }: { label: string; value: number; min: number; onChange: (n: number) => void }) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      <button type="button" aria-label={`Færre ${label.toLowerCase()}`} onClick={() => onChange(Math.max(min, value - 1))} className="flex size-9 items-center justify-center rounded-full bg-muted">
        <Minus className="size-4" />
      </button>
      <span className="w-14 text-center text-xs text-muted-foreground">
        <span className="block text-base tabular-nums text-foreground">{value}</span>
        {label}
      </span>
      <button type="button" aria-label={`Flere ${label.toLowerCase()}`} onClick={() => onChange(Math.min(12, value + 1))} className="flex size-9 items-center justify-center rounded-full bg-muted">
        <Plus className="size-4" />
      </button>
    </div>
  );
}

function RatePanel({ pending, onSave }: { pending: boolean; onSave: (rating: number | null, comment: string) => void }) {
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  return (
    <div className="mt-3 rounded-lg border border-border bg-surface p-4">
      <p className="text-sm text-muted-foreground">Hvordan ble den?</p>
      <div className="my-3 flex justify-center gap-2" role="radiogroup" aria-label="Vurdering">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} av 5`} onClick={() => setRating(n)} className="p-1">
            <Star className={cn("size-8", rating !== null && n <= rating ? "fill-accent text-accent" : "text-muted-foreground")} strokeWidth={1.5} />
          </button>
        ))}
      </div>
      <input
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder="Kommentar (valgfritt), f.eks. «barnet elsket den»"
        className="h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
      />
      <Button className="mt-3 w-full" disabled={pending} onClick={() => onSave(rating, comment)}>
        Lagre i historikken
      </Button>
    </div>
  );
}
