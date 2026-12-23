"use server";

import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { decodeBankFile, parseBankCsv } from "@/lib/bank/csv";
import { ALL_CATEGORIES, SPENDING, transactionHashes } from "@/lib/budget/categories";
import { AiUnavailable } from "@/lib/ai/run";
import { budgetAdvice, type BudgetAdvice } from "@/lib/ai/budget";

export type Result = { ok: true; message?: string } | { ok: false; error: string };

const num = (v: FormDataEntryValue | null) => {
  const n = Number(String(v ?? "").replace(/\s/g, "").replace(",", "."));
  return String(v ?? "").trim() && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

export async function saveBudgetSettings(form: FormData): Promise<Result> {
  const profile = await requireProfile();
  const limits: Record<string, number> = {};
  for (const cat of SPENDING) {
    const v = num(form.get(`limit:${cat}`));
    if (v !== null) limits[cat] = v;
  }
  const supabase = await createClient();
  const { error } = await supabase.from("budget_settings").upsert({
    household_id: profile.household_id,
    income_nok: num(form.get("income")),
    savings_goal_nok: num(form.get("goal")),
    limits,
    updated_at: new Date().toISOString(),
  });
  if (error) return { ok: false, error: "Kunne ikke lagre." };
  revalidatePath("/budsjett");
  return { ok: true, message: "Lagret." };
}

/** Saves the transactions from one or more bank files. Overlapping files are fine: nothing is counted twice. */
export async function uploadBudgetFiles(form: FormData): Promise<Result> {
  const profile = await requireProfile();
  const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return { ok: false, error: "Velg en eller flere filer først." };
  const supabase = await createClient();
  let read = 0;
  let added = 0;
  const problems: string[] = [];
  for (const file of files.slice(0, 24)) {
    if (file.size > 3_900_000) {
      problems.push(`${file.name} er for stor`);
      continue;
    }
    const { transactions, error } = parseBankCsv(await decodeBankFile(file));
    if (error) {
      problems.push(`${file.name}: ${error}`);
      continue;
    }
    read += transactions.length;
    const hashes = transactionHashes(transactions);
    const rows = transactions.map((t, i) => ({
      household_id: profile.household_id,
      date: t.date,
      text: t.text.slice(0, 300),
      amount: t.amount,
      hash: hashes[i],
    }));
    for (let i = 0; i < rows.length; i += 500) {
      const { data, error: saveError } = await supabase
        .from("bank_transactions")
        .upsert(rows.slice(i, i + 500), { onConflict: "household_id,hash", ignoreDuplicates: true })
        .select("id");
      if (saveError) return { ok: false, error: "Kunne ikke lagre transaksjonene." };
      added += data?.length ?? 0;
    }
  }
  revalidatePath("/budsjett");
  if (!read) return { ok: false, error: problems.join(". ") || "Fant ingen transaksjoner." };
  const dupes = read - added;
  return {
    ok: true,
    message: `Leste ${read} transaksjoner${dupes ? `, hvorav ${dupes} var lastet opp før` : ""}.${problems.length ? ` ${problems.join(". ")}.` : ""}`,
  };
}

export async function setMerchantCategory(merchantKey: string, category: string): Promise<Result> {
  const profile = await requireProfile();
  if (!(ALL_CATEGORIES as string[]).includes(category)) return { ok: false, error: "Ukjent kategori." };
  const supabase = await createClient();
  must(await supabase
    .from("bank_merchant_categories")
    .upsert({ household_id: profile.household_id, merchant_key: merchantKey.slice(0, 100), category }));
  revalidatePath("/budsjett");
  return { ok: true };
}

export async function deleteAllTransactions(): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("bank_transactions").delete().eq("household_id", profile.household_id));
  revalidatePath("/budsjett");
  return { ok: true, message: "Alle transaksjoner er slettet." };
}

export async function askBudgetAdvice(question: string): Promise<{ ok: true; advice: BudgetAdvice } | { ok: false; error: string }> {
  const profile = await requireProfile();
  try {
    return { ok: true, advice: await budgetAdvice(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, question) };
  } catch (err) {
    if (err instanceof AiUnavailable) return { ok: false, error: err.message || "Claude er ikke slått på." };
    if (err instanceof Anthropic.APIError) return { ok: false, error: "Fikk ikke kontakt med Claude. Prøv igjen om litt." };
    throw err;
  }
}
