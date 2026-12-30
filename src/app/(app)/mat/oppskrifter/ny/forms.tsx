"use client";

import { useActionState, useState } from "react";
import { Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MEAL_LABELS, MEALS, type Meal } from "@/lib/recipes/meals";
import { GroupChips } from "../group-chips";
import { createRecipeManually, importRecipeFromUrl } from "../../actions";

const field = "w-full rounded-md border border-border bg-surface px-4 py-3 text-base placeholder:text-muted-foreground focus:border-accent focus:outline-none";

export function NewRecipeForms() {
  const [importState, importAction, importing] = useActionState(importRecipeFromUrl, null);
  const [manualState, manualAction, saving] = useActionState(createRecipeManually, null);

  const [meals, setMeals] = useState<Meal[]>([]);

  return (
    <div className="space-y-10 px-5 pb-10">
      <section>
        <h2 className="text-lg font-medium">Fra en lenke</h2>
        <p className="mb-3 text-sm text-muted-foreground">
          Lim inn lenken til en oppskrift, for eksempel fra Matprat, Tine, Godt.no eller en matblogg.
        </p>
        <form action={importAction} className="space-y-3">
          <Input name="url" type="url" inputMode="url" placeholder="https://…" required />
          <Button type="submit" className="w-full" disabled={importing}>
            <Link2 /> {importing ? "Henter oppskriften …" : "Hent oppskrift"}
          </Button>
          {importState && !importState.ok && <p className="text-sm text-danger">{importState.error}</p>}
        </form>
      </section>

      <section>
        <h2 className="text-lg font-medium">Skriv inn selv</h2>
        <p className="mb-3 text-sm text-muted-foreground">
          Mengdene gjelder for 2 voksne og 1 barn. Én ingrediens og ett steg per linje.
        </p>
        <form action={manualAction} className="space-y-3">
          <Input name="title" placeholder="Navn, f.eks. «Mormors fiskegrateng»" required />
          <Input name="description" placeholder="Kort beskrivelse (valgfritt)" />
          <div className="grid grid-cols-2 gap-2">
            <Input name="total_minutes" type="number" inputMode="numeric" placeholder="Total tid (min)" />
            <Input name="active_minutes" type="number" inputMode="numeric" placeholder="Aktiv tid (min)" />
          </div>
          <select name="difficulty" defaultValue="" className={field + " h-12"}>
            <option value="">Vanskelighetsgrad (valgfritt)</option>
            <option value="enkel">Enkel</option>
            <option value="middels">Middels</option>
            <option value="krevende">Krevende</option>
          </select>
          <GroupChips legend="Spises som (valgfritt)" hint="Velger du ingen, sorteres den automatisk. Kan endres senere." options={MEALS} labels={MEAL_LABELS} value={meals} onChange={setMeals} />
          {meals.map((m) => (
            <input key={m} type="hidden" name="meals" value={m} />
          ))}
          <textarea name="ingredients" rows={6} className={field} placeholder={"400 g kjøttdeig\n1 boks hakkede tomater\n2 fedd hvitløk"} />
          <textarea name="steps" rows={5} className={field} placeholder={"Brun kjøttdeigen.\nTilsett tomatene og la det koke i 20 minutter."} />
          <Button type="submit" variant="outline" className="w-full" disabled={saving}>
            {saving ? "Lagrer …" : "Lagre oppskrift"}
          </Button>
          {manualState && !manualState.ok && <p className="text-sm text-danger">{manualState.error}</p>}
        </form>
      </section>
    </div>
  );
}
