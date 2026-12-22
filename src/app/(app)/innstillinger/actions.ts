"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";

export async function saveFoodSettings(weekGoal: number, diet: string) {
  const profile = await requireProfile();
  const goal = Math.round(weekGoal);
  if (!Number.isFinite(goal) || goal < 100 || goal > 50_000) return { ok: false as const, error: "Velg et ukesmål på minst 100 kr." };
  const supabase = await createClient();
  const { error } = await supabase
    .from("household_settings")
    .upsert({ household_id: profile.household_id, week_goal_nok: goal, diet_notes: diet.trim().slice(0, 500) || null, updated_at: new Date().toISOString() });
  if (error) return { ok: false as const, error: "Kunne ikke lagre." };
  revalidatePath("/", "layout");
  return { ok: true as const };
}
