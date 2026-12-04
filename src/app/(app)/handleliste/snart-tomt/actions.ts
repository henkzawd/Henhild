"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireProfile } from "@/lib/session";
import { addDays, todayInOslo } from "@/lib/dates";
import { mainListId } from "@/lib/shopping/server";
import { categorize } from "@/lib/shopping/categorize";
import { normalizeName, snoozeDays } from "@/lib/shopping/running-low";

/** For case-insensitive exact matches with ilike. */
const exact = (name: string) => name.trim().replace(/[%_\\]/g, "\\$&");

export type Result = { ok: true; message?: string } | { ok: false; error: string };

function refresh() {
  revalidatePath("/");
  revalidatePath("/handleliste");
  revalidatePath("/handleliste/snart-tomt");
}

/** The family's row for an item, made if it doesn't exist yet. */
async function staple(name: string) {
  const supabase = await createClient();
  const clean = name.trim().slice(0, 80);
  const { data } = await supabase.from("staples").select("id").ilike("name", exact(clean)).maybeSingle();
  if (data) return { supabase, id: data.id as string };
  const { data: created } = await supabase.from("staples").insert({ name: clean }).select("id").single();
  return { supabase, id: (created?.id as string | undefined) ?? null };
}

/** "Legg på listen" from places that don't have the live list open (I dag). */
export async function addRunningLowToList(name: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const listId = await mainListId(supabase);
  if (!listId) return { ok: false, error: "Fant ingen handleliste." };
  const { data: last } = await supabase
    .from("purchase_log")
    .select("name, category")
    .ilike("name", exact(name))
    .order("purchased_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { error } = await supabase
    .from("shopping_items")
    .insert({ list_id: listId, name: last?.name ?? name.trim(), category: last?.category ?? categorize(name) });
  if (error) return { ok: false, error: "Kunne ikke legge til." };
  refresh();
  return { ok: true };
}

/** "Kjøpt" for things bought outside the list, e.g. bread at the bakery. */
export async function markBought(name: string): Promise<Result> {
  const profile = await requireProfile();
  const admin = createAdminClient();
  const { error } = await admin.from("purchase_log").insert({
    household_id: profile.household_id,
    name: name.trim().slice(0, 80),
    category: categorize(name),
    purchased_by: profile.id,
    source: "butikk",
  });
  if (error) return { ok: false, error: "Kunne ikke lagre." };
  // Bought now, so any "Ikke nå" is no longer needed.
  await admin.from("staples").update({ snoozed_until: null }).eq("household_id", profile.household_id).ilike("name", exact(name));
  refresh();
  return { ok: true };
}

/** "Ikke nå": hide it for a while. */
export async function snoozeRunningLow(name: string, intervalDays: number): Promise<Result> {
  await requireProfile();
  const { supabase, id } = await staple(name);
  if (!id) return { ok: false, error: "Kunne ikke lagre." };
  await supabase
    .from("staples")
    .update({ snoozed_until: addDays(todayInOslo(), snoozeDays(intervalDays)) })
    .eq("id", id);
  refresh();
  return { ok: true };
}

export type StapleInput = {
  name: string;
  buy_where: "liste" | "butikk";
  store: string | null;
  interval_days: number | null;
  muted: boolean;
};

/** Changes from the "Snart tomt" page: where it is bought, how often, or never suggest it. */
export async function saveStaple(input: StapleInput): Promise<Result> {
  await requireProfile();
  const name = input.name.trim();
  if (!name) return { ok: false, error: "Mangler navn." };
  const interval = input.interval_days === null || !Number.isFinite(input.interval_days) ? null : Math.round(input.interval_days);
  if (interval !== null && (interval < 1 || interval > 365)) return { ok: false, error: "Skriv et antall dager mellom 1 og 365." };
  const store = input.buy_where === "butikk" ? input.store?.trim().slice(0, 60) || null : null;
  const { supabase, id } = await staple(name);
  if (!id) return { ok: false, error: "Kunne ikke lagre." };
  const { error } = await supabase
    .from("staples")
    .update({ buy_where: input.buy_where, store, interval_days: interval, muted: input.muted, snoozed_until: null })
    .eq("id", id);
  if (error) return { ok: false, error: "Kunne ikke lagre." };
  refresh();
  return { ok: true, message: "Lagret." };
}

/** A regular buy the app hasn't noticed yet, e.g. "kaffe fra Tim Wendelboe, hver 3. uke". */
export async function addStaple(input: StapleInput): Promise<Result> {
  await requireProfile();
  if (!normalizeName(input.name)) return { ok: false, error: "Skriv hva dere kjøper." };
  if (input.interval_days === null) return { ok: false, error: "Skriv hvor ofte, i dager." };
  const res = await saveStaple(input);
  if (!res.ok) return res;
  // Count today as the last time, so the reminder comes after one interval.
  return markBought(input.name);
}
