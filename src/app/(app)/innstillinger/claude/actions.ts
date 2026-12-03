"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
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
  await supabase.from("api_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id);
  revalidatePath("/innstillinger/claude");
}
