"use server";

import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { AiUnavailable } from "@/lib/ai/run";
import { mealIdeasFromPurchases, priceCheckList, type MealIdea, type PriceCheck } from "@/lib/ai/groceries";
import { callTool } from "@/lib/mcp/tools";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function guarded<T>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (err) {
    if (err instanceof AiUnavailable) return { ok: false, error: err.message || "Claude er ikke slått på." };
    if (err instanceof Anthropic.APIError) return { ok: false, error: "Fikk ikke kontakt med Claude. Prøv igjen om litt." };
    throw err;
  }
}

export async function checkListPrices(listId: string): Promise<Result<PriceCheck>> {
  const profile = await requireProfile();
  return guarded(() => priceCheckList(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, listId));
}

export async function suggestMealIdeas(wishes: string): Promise<Result<MealIdea[]>> {
  const profile = await requireProfile();
  return guarded(() => mealIdeasFromPurchases(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, wishes));
}

export async function addMissingToList(items: string[]): Promise<Result<number>> {
  const profile = await requireProfile();
  const varer = items.map((i) => i.trim().slice(0, 100)).filter(Boolean).slice(0, 30);
  if (!varer.length) return { ok: false, error: "Ingenting å legge til." };
  const res = await callTool({ admin: createAdminClient(), householdId: profile.household_id, userId: profile.id }, "legg_til_varer", { varer });
  if (res.isError) return { ok: false, error: "Kunne ikke legge varene på listen." };
  revalidatePath("/handleliste");
  return { ok: true, data: varer.length };
}
