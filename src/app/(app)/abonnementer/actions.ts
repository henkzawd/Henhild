"use server";

import { revalidatePath } from "next/cache";
import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { todayInOslo } from "@/lib/dates";
import { decodeBankFile, parseBankCsv, summarize } from "@/lib/bank/csv";
import { analyzeWithClaude, analyzeWithoutClaude, type BankAnalysis, type SubscriptionCandidate } from "@/lib/ai/bank";
import { hasAnthropicKey } from "@/lib/ai/config";
import { AiUnavailable } from "@/lib/ai/run";
import { askAboutShops, type ShopQuestion } from "@/lib/ai/shops";
import { ensureYearlyReview, isBilling, SUBSCRIPTION_COLUMNS, syncRenewalTask, upcomingCharge, type Billing, type Subscription } from "@/lib/subscriptions";

export type Result = { ok: true; message?: string } | { ok: false; error: string };

export type SubscriptionInput = {
  name: string;
  amount_nok: number;
  billing: string;
  next_charge: string | null;
  category: string | null;
  notes: string | null;
  remind_before_renewal: boolean;
  active: boolean;
  binding_until: string | null;
  owner_id: string | null;
};

function clean(input: SubscriptionInput) {
  const name = input.name.trim();
  if (!name) return { error: "Gi abonnementet et navn." };
  const amount = Number(input.amount_nok);
  if (!Number.isFinite(amount) || amount < 0) return { error: "Skriv inn et gyldig beløp." };
  if (!isBilling(input.billing)) return { error: "Velg hvor ofte det trekkes." };
  const date = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const next = date(input.next_charge);
  return {
    row: {
      name,
      amount_nok: Math.round(amount * 100) / 100,
      billing: input.billing,
      next_charge: next,
      category: input.category?.trim() || null,
      notes: input.notes?.trim() || null,
      remind_before_renewal: input.remind_before_renewal,
      active: input.active,
      binding_until: date(input.binding_until),
      owner_id: input.owner_id || null,
    },
  };
}

export async function saveSubscription(id: string | null, input: SubscriptionInput, source = "app"): Promise<Result> {
  const profile = await requireProfile();
  const c = clean(input);
  if (!c.row) return { ok: false, error: c.error! };
  const supabase = await createClient();
  if (id && c.row.next_charge) {
    // The form shows the coming charge. Left as it was, the original date is kept, so "den 31." isn't lost in February.
    const { data: before } = await supabase.from("subscriptions").select("next_charge, billing").eq("id", id).maybeSingle();
    if (before && c.row.next_charge === upcomingCharge(before.next_charge as string | null, before.billing as Billing, todayInOslo())) {
      c.row.next_charge = before.next_charge as string;
    }
  }
  const query = id
    ? supabase.from("subscriptions").update(c.row).eq("id", id)
    : supabase.from("subscriptions").insert({ ...c.row, source });
  const { data, error } = await query.select(SUBSCRIPTION_COLUMNS).single();
  if (error || !data) return { ok: false, error: "Kunne ikke lagre." };
  await syncRenewalTask(supabase, data as Subscription);
  await ensureYearlyReview(supabase, profile.household_id, todayInOslo());
  revalidatePath("/abonnementer");
  return { ok: true, message: id ? "Lagret." : `${c.row.name} er lagt til.` };
}

export async function deleteSubscription(id: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("subscriptions").select("reminder_task_id, binding_task_id").eq("id", id).single();
  const tasks = [data?.reminder_task_id, data?.binding_task_id].filter(Boolean) as string[];
  if (tasks.length) must(await supabase.from("tasks").delete().in("id", tasks));
  must(await supabase.from("subscriptions").delete().eq("id", id));
  revalidatePath("/abonnementer");
  return { ok: true };
}

/** Adds a subscription Claude found in the bank file. */
export async function addCandidate(c: SubscriptionCandidate): Promise<Result> {
  const billing = isBilling(c.billing) ? c.billing : "month";
  return saveSubscription(
    null,
    {
      name: c.name,
      amount_nok: c.amount_nok,
      billing,
      next_charge: c.last_charged ?? null,
      category: c.category,
      notes: null,
      remind_before_renewal: true,
      active: true,
      binding_until: null,
      owner_id: null,
    },
    "bank",
  );
}

/**
 * Reads an uploaded bank statement, finds subscriptions and frequent expenses, and keeps only the
 * summary. The file itself is not saved.
 */
export async function uploadBankFile(form: FormData): Promise<Result & { questions?: ShopQuestion[] }> {
  const profile = await requireProfile();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Velg en fil først." };
  if (file.size > 3_900_000) return { ok: false, error: "Filen er for stor (maks 4 MB). Velg en kortere periode." };

  const { transactions, error } = parseBankCsv(await decodeBankFile(file));
  if (error) return { ok: false, error };
  const dates = transactions.map((t) => t.date).sort();
  const from = dates[0];
  const to = dates[dates.length - 1];
  const months = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / (30.4 * 86_400_000)));
  const merchants = summarize(transactions);

  const supabase = await createClient();
  const { data: existing } = await supabase.from("subscriptions").select("name").eq("active", true);
  const names = (existing ?? []).map((s) => s.name as string);

  // Questions about shops they use often run alongside the analysis, and never stop the upload.
  const questionsPromise = askAboutShops(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, merchants).catch(
    () => [] as ShopQuestion[],
  );
  let analysis: BankAnalysis;
  let note = "";
  if (hasAnthropicKey()) {
    try {
      analysis = await analyzeWithClaude(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, merchants, { from, to, months }, names);
    } catch (err) {
      if (!(err instanceof AiUnavailable) && !(err instanceof Anthropic.APIError)) throw err;
      analysis = analyzeWithoutClaude(merchants, months);
      note = err instanceof AiUnavailable ? ` ${err.message}` : " Claude svarte ikke, så appen gjorde en enkel gjennomgang.";
    }
  } else {
    analysis = analyzeWithoutClaude(merchants, months);
  }
  const known = new Set(names.map((n) => n.toLowerCase()));
  analysis.subscriptions = analysis.subscriptions.filter((s) => !known.has(s.name.toLowerCase()));

  const { error: saveError } = await supabase.from("bank_imports").insert({
    filename: file.name.slice(0, 120),
    transactions: transactions.length,
    from_date: from,
    to_date: to,
    analysis,
  });
  if (saveError) return { ok: false, error: "Kunne ikke lagre resultatet." };
  revalidatePath("/abonnementer");
  return { ok: true, message: `Leste ${transactions.length} transaksjoner.${note}`, questions: await questionsPromise };
}

export async function deleteBankImports(): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("bank_imports").delete().eq("household_id", profile.household_id));
  revalidatePath("/abonnementer");
  return { ok: true };
}
