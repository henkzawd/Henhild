"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { hashToken, newToken } from "@/lib/mcp/server";

/** Makes a new connector key. The key itself is shown once and never stored. */
export async function createApiToken(name: string) {
  await requireProfile();
  const token = newToken();
  const supabase = await createClient();
  const { error } = await supabase
    .from("api_tokens")
    .insert({ name: name.trim() || "Claude", token_hash: hashToken(token) });
  if (error) return { ok: false as const, error: "Kunne ikke lage nøkkel." };
  revalidatePath("/innstillinger/claude");
  return { ok: true as const, token };
}

export async function revokeApiToken(id: string) {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("api_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id));
  revalidatePath("/innstillinger/claude");
}

/** The most Claude may cost the household per month, in kroner. */
export async function setAiBudget(nok: number) {
  const profile = await requireProfile();
  const value = Math.round(nok);
  if (!Number.isFinite(value) || value < 0 || value > 5000) return { ok: false as const, error: "Velg et beløp mellom 0 og 5000 kr." };
  const supabase = await createClient();
  const { error } = await supabase
    .from("household_settings")
    .upsert({ household_id: profile.household_id, ai_budget_nok: value, updated_at: new Date().toISOString() });
  if (error) return { ok: false as const, error: "Kunne ikke lagre grensen." };
  revalidatePath("/innstillinger/claude");
  return { ok: true as const };
}
