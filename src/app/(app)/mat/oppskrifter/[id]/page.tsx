import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getRecipe } from "@/lib/recipes/queries";
import { addDays, formatDay, todayInOslo } from "@/lib/dates";
import { RecipeView } from "./recipe-view";

export async function generateMetadata({ params }: PageProps<"/mat/oppskrifter/[id]">): Promise<Metadata> {
  const { id } = await params;
  const data = await getRecipe(id);
  return { title: data?.recipe.title ?? "Oppskrift" };
}

export default async function RecipePage({ params }: PageProps<"/mat/oppskrifter/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const data = await getRecipe(id);
  if (!data) notFound();

  const today = todayInOslo();
  const days = Array.from({ length: 10 }, (_, i) => {
    const date = addDays(today, i);
    return { date, label: i === 0 ? "I dag" : i === 1 ? "I morgen" : formatDay(date, { weekday: "long", day: "numeric", month: "short" }) };
  });

  return <RecipeView {...data} days={days} />;
}
