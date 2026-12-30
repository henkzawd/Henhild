import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/session";
import { loadRecipe } from "@/lib/mcp/recipe-tools";
import { recipeToForm } from "@/lib/recipes/edit-form";
import { createAdminClient } from "@/lib/supabase/admin";
import { EditRecipeForm } from "./edit-form";

export const metadata: Metadata = { title: "Endre oppskrift" };

export default async function EditRecipePage({ params, searchParams }: PageProps<"/mat/oppskrifter/[id]/endre">) {
  const [{ id }, { dag }, profile] = await Promise.all([params, searchParams, requireProfile()]);
  const found = await loadRecipe({ admin: createAdminClient(), householdId: profile.household_id, userId: profile.id }, id);
  if (!found) notFound();
  // Opened from a dinner in the menu: go back to that dinner afterwards.
  const day = typeof dag === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dag) ? dag : null;
  return <EditRecipeForm recipeId={id} initial={recipeToForm(found.recipe, found.ingredients)} oneOff={found.recipe.one_off === true} day={day} />;
}
