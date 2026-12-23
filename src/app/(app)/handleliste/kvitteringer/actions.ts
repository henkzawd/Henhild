"use server";

import { revalidatePath } from "next/cache";
import Anthropic from "@anthropic-ai/sdk";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { AiUnavailable } from "@/lib/ai/run";
import { readReceipt, type MediaType } from "@/lib/ai/receipt";

export type Result = { ok: true; message: string } | { ok: false; error: string };

const TYPES: MediaType[] = ["image/jpeg", "image/png", "image/webp", "image/gif"];

export async function scanReceipt(form: FormData): Promise<Result> {
  const profile = await requireProfile();
  const file = form.get("photo");
  if (!(file instanceof File) || !file.size) return { ok: false, error: "Ta et bilde først." };
  if (!TYPES.includes(file.type as MediaType)) return { ok: false, error: "Bruk et bilde (JPG eller PNG)." };
  if (file.size > 3_900_000) return { ok: false, error: "Bildet er for stort." };
  try {
    const data = Buffer.from(await file.arrayBuffer()).toString("base64");
    const r = await readReceipt(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, { data, mediaType: file.type as MediaType });
    revalidatePath("/handleliste/kvitteringer");
    const total = r.total ? `, ${Math.round(r.total).toLocaleString("nb-NO")} kr` : "";
    return { ok: true, message: `Leste ${r.count} varer${r.store ? ` fra ${r.store}` : ""}${total}.` };
  } catch (err) {
    if (err instanceof AiUnavailable) return { ok: false, error: err.message };
    if (err instanceof Anthropic.APIError) return { ok: false, error: "Claude svarte ikke. Prøv igjen om litt." };
    throw err;
  }
}

export async function deleteReceipt(id: string) {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("receipts").delete().eq("id", id));
  revalidatePath("/handleliste/kvitteringer");
}
