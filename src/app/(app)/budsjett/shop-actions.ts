"use server";

import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { allRows } from "@/lib/supabase/all-rows";
import { requireProfile } from "@/lib/session";
import { addDays, todayInOslo } from "@/lib/dates";
import { summarize } from "@/lib/bank/csv";
import { AiUnavailable } from "@/lib/ai/run";
import { askAboutShops, saveShopAnswers, type ShopAnswer, type ShopQuestion } from "@/lib/ai/shops";

/** Questions about shops in the transactions saved for the budget. Empty when there is nothing new to ask. */
export async function shopQuestionsFromBudget(): Promise<ShopQuestion[]> {
  const profile = await requireProfile();
  const admin = createAdminClient();
  const rows = await allRows<{ date: string; text: string; amount: number }>(
    (from, to) =>
      admin
        .from("bank_transactions")
        .select("date, text, amount")
        .eq("household_id", profile.household_id)
        .gte("date", addDays(todayInOslo(), -365))
        .order("date", { ascending: false })
        .order("id")
        .range(from, to),
    10_000,
  );
  const transactions = rows.map((t) => ({ ...t, amount: Number(t.amount) }));
  try {
    return await askAboutShops(admin, { householdId: profile.household_id, userId: profile.id }, summarize(transactions));
  } catch (err) {
    // The questions are a bonus; never let them spoil the upload.
    if (err instanceof AiUnavailable || err instanceof Anthropic.APIError) return [];
    throw err;
  }
}

export async function answerShopQuestions(answers: ShopAnswer[]): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const profile = await requireProfile();
  try {
    const learned = await saveShopAnswers(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, answers.slice(0, 6));
    revalidatePath("/budsjett");
    revalidatePath("/handleliste/snart-tomt");
    return {
      ok: true,
      message: learned.length
        ? `Takk! Appen minner dere på ${learned.join(", ")} når det nærmer seg, uten å legge det på handlelisten.`
        : "Takk, det er notert.",
    };
  } catch (err) {
    if (err instanceof AiUnavailable) return { ok: false, error: err.message };
    if (err instanceof Anthropic.APIError) return { ok: false, error: "Fikk ikke kontakt med Claude. Prøv igjen om litt." };
    throw err;
  }
}
