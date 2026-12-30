"use client";

import { useState } from "react";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import { useSafeTransition } from "@/components/safe-transition";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MEAL_LABELS, MEALS, SIDE_KINDS, SIDE_LABELS } from "@/lib/recipes/meals";
import type { RecipeForm } from "@/lib/recipes/edit-form";
import { cn } from "@/lib/utils";
import { editRecipe } from "../../../actions";
import { GroupChips } from "../../group-chips";

const area = "w-full rounded-md border border-border bg-surface px-4 py-3 text-base placeholder:text-muted-foreground focus:border-accent focus:outline-none";

type Props = { recipeId: string; initial: RecipeForm; oneOff: boolean; day: string | null };

export function EditRecipeForm({ recipeId, initial, oneOff, day }: Props) {
  const [form, setForm] = useState(initial);
  // Stable keys, so removing a line in the middle doesn't move the cursor or the text in the others.
  const [keys, setKeys] = useState(() => initial.ingredients.map((_, n) => n));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useSafeTransition();

  const set = (change: Partial<RecipeForm>) => setForm({ ...form, ...change });
  const setIngredient = (n: number, change: Partial<RecipeForm["ingredients"][number]>) =>
    set({ ingredients: form.ingredients.map((i, m) => (m === n ? { ...i, ...change } : i)) });

  function save() {
    setError(null);
    startTransition(async () => {
      const res = await editRecipe(recipeId, form, day);
      if (res && !res.ok) setError(res.error);
    });
  }

  return (
    <form
      className="space-y-8 px-5 pb-10"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div>
        <h2 className="text-2xl font-medium leading-tight">Endre oppskrift</h2>
        {oneOff && <p className="mt-2 text-sm text-muted-foreground">Endringen gjelder bare for denne middagen.</p>}
      </div>

      <section className="space-y-3">
        <Field label="Navn">
          <Input value={form.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} required />
        </Field>
        <Field label="Kort beskrivelse">
          <textarea rows={2} maxLength={2000} className={area} value={form.description} onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Total tid (min)">
            <Input inputMode="numeric" maxLength={4} value={form.totalMinutes} onChange={(e) => set({ totalMinutes: e.target.value })} />
          </Field>
          <Field label="Aktiv tid (min)">
            <Input inputMode="numeric" maxLength={4} value={form.activeMinutes} onChange={(e) => set({ activeMinutes: e.target.value })} />
          </Field>
        </div>
        <Field label="Vanskelighetsgrad">
          <select value={form.difficulty} onChange={(e) => set({ difficulty: e.target.value as RecipeForm["difficulty"] })} className={cn(area, "h-12")}>
            <option value="">Ikke valgt</option>
            <option value="enkel">Enkel</option>
            <option value="middels">Middels</option>
            <option value="krevende">Krevende</option>
          </select>
        </Field>
        <GroupChips legend="Spises som" options={MEALS} labels={MEAL_LABELS} value={form.meals} onChange={(meals) => set({ meals })} />
        {form.meals.includes("middag") && (
          <GroupChips legend="Passer godt med" hint="Dette foreslås ved siden av retten når dere velger den til middag." options={SIDE_KINDS} labels={SIDE_LABELS} value={form.goesWith} onChange={(goesWith) => set({ goesWith })} />
        )}
        {form.meals.includes("siderett") && (
          <GroupChips legend="Type siderett" hint="Bestemmer hvilke middager den foreslås til." options={SIDE_KINDS} labels={SIDE_LABELS} value={form.sideKinds} onChange={(sideKinds) => set({ sideKinds })} />
        )}
      </section>

      <section>
        <h3 className="mb-3 text-lg font-medium">Ingredienser</h3>
        <p className="mb-2 text-sm text-muted-foreground">Hvor mange gjelder mengdene for?</p>
        <div className="mb-4 grid grid-cols-2 gap-3">
          <Field label="Voksne">
            <Input inputMode="numeric" maxLength={2} value={form.adults} onChange={(e) => set({ adults: e.target.value })} />
          </Field>
          <Field label="Barn">
            <Input inputMode="numeric" maxLength={2} value={form.children} onChange={(e) => set({ children: e.target.value })} />
          </Field>
        </div>
        <ul className="space-y-3">
          {form.ingredients.map((i, n) => {
            const of = i.name || `ingrediens ${n + 1}`;
            return (
              <li key={keys[n]} className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex gap-2">
                  <Input aria-label={`Navn på ingrediens ${n + 1}`} placeholder="Vare, f.eks. «Hvitløk»" maxLength={200} value={i.name} onChange={(e) => setIngredient(n, { name: e.target.value })} className="min-w-0 flex-1 px-3" />
                  <button
                    type="button"
                    aria-label={`Fjern ${of}`}
                    className="flex size-12 shrink-0 items-center justify-center rounded-md text-muted-foreground active:bg-muted"
                    onClick={() => {
                      set({ ingredients: form.ingredients.filter((_, m) => m !== n) });
                      setKeys(keys.filter((_, m) => m !== n));
                    }}
                  >
                    <Trash2 className="size-5" />
                  </button>
                </div>
                <div className="grid grid-cols-[1fr_1fr_2fr] gap-2">
                  <Input aria-label={`Mengde av ${of}`} placeholder="Antall" maxLength={20} value={i.amount} onChange={(e) => setIngredient(n, { amount: e.target.value })} className="px-3" />
                  <Input aria-label={`Enhet for ${of}`} placeholder="Enhet" maxLength={40} autoCapitalize="none" value={i.unit} onChange={(e) => setIngredient(n, { unit: e.target.value })} className="px-3" />
                  <Input aria-label={`Merknad til ${of}`} placeholder="Merknad" maxLength={500} autoCapitalize="none" value={i.note} onChange={(e) => setIngredient(n, { note: e.target.value })} className="px-3" />
                </div>
                <label className="flex min-h-9 items-center gap-2 text-sm text-muted-foreground">
                  <input type="checkbox" checked={i.optional} onChange={(e) => setIngredient(n, { optional: e.target.checked })} className="size-5 accent-primary" />
                  Valgfri
                </label>
              </li>
            );
          })}
        </ul>
        {form.ingredients.length < 80 && (
          <Button
            type="button"
            variant="secondary"
            className="mt-3 w-full"
            onClick={() => {
              set({ ingredients: [...form.ingredients, { amount: "", unit: "", name: "", note: "", optional: false }] });
              setKeys([...keys, Math.max(-1, ...keys) + 1]);
            }}
          >
            <Plus /> Legg til ingrediens
          </Button>
        )}
      </section>

      <section>
        <h3 className="text-lg font-medium">Slik gjør du</h3>
        <p className="mb-3 text-sm text-muted-foreground">Ett steg per linje.</p>
        <textarea aria-label="Slik gjør du" rows={12} maxLength={20000} className={area} value={form.steps} onChange={(e) => set({ steps: e.target.value })} />
      </section>

      <div className="space-y-3">
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Link href={`/mat/oppskrifter/${recipeId}${day ? `?dag=${day}` : ""}`} replace className={buttonVariants({ variant: "outline" })}>
            Avbryt
          </Link>
          <Button type="submit" disabled={pending}>
            {pending ? "Lagrer …" : "Lagre"}
          </Button>
        </div>
      </div>
    </form>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
