import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { hasAnthropicKey } from "@/lib/ai/config";
import { getRecipe, plannedDinner } from "@/lib/recipes/queries";
import { addDays, formatDay, todayInOslo } from "@/lib/dates";
import { RecipeView } from "./recipe-view";

export async function generateMetadata({ params }: PageProps<"/mat/oppskrifter/[id]">): Promise<Metadata> {
  const { id } = await params;
  const data = await getRecipe(id);
  return { title: data?.recipe.title ?? "Oppskrift" };
}

// «Gjøre endringer?» asks Claude for a changed recipe.
export const maxDuration = 120;

export default async function RecipePage({ params, searchParams }: PageProps<"/mat/oppskrifter/[id]">) {
  const [{ id }, { dag }] = await Promise.all([params, searchParams]);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  // Opened from the menu: the dinner that day can be changed from here.
  const day = typeof dag === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dag) ? dag : null;
  const [data, dinner] = await Promise.all([getRecipe(id), day ? plannedDinner(id, day) : null]);
  if (!data) notFound();

  const today = todayInOslo();
  const days = Array.from({ length: 10 }, (_, i) => {
    const date = addDays(today, i);
    return { date, label: i === 0 ? "I dag" : i === 1 ? "I morgen" : formatDay(date, { weekday: "long", day: "numeric", month: "short" }) };
  });

  return <RecipeView {...data} days={days} dinner={dinner} ai={hasAnthropicKey()} />;
}
