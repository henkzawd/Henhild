"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireProfile } from "@/lib/session";
import { isSafePublicUrl } from "@/lib/recipes/import";
import { checkWish, WISH_COLUMNS, type Wish } from "@/lib/wishes/check";

export type Result = { ok: true; message?: string; id?: string } | { ok: false; error: string };

export type WishInput = {
  title: string;
  url: string | null;
  notes: string | null;
  target_price: number | null;
  check_frequency: "daily" | "weekly" | "never";
  priority: number;
};

function clean(v: WishInput) {
  const title = v.title.trim();
  if (!title) return { error: "Skriv hva dere ønsker dere." };
  const url = v.url?.trim() || null;
  if (url && !isSafePublicUrl(url)) return { error: "Lenken ser ikke riktig ut. Den skal starte med https://" };
  const target = v.target_price === null || Number.isNaN(v.target_price) ? null : Math.max(0, Math.round(v.target_price));
  if (!["daily", "weekly", "never"].includes(v.check_frequency)) return { error: "Velg hvor ofte prisen skal sjekkes." };
  const priority = [1, 2, 3].includes(v.priority) ? v.priority : 2;
  return { row: { title, url, notes: v.notes?.trim() || null, target_price: target, check_frequency: v.check_frequency, priority } };
}

export async function saveWish(id: string | null, input: WishInput): Promise<Result> {
  await requireProfile();
  const c = clean(input);
  if (!c.row) return { ok: false, error: c.error! };
  const supabase = await createClient();
  const { data, error } = id
    ? await supabase.from("wishes").update(c.row).eq("id", id).select("id").single()
    : await supabase.from("wishes").insert(c.row).select("id").single();
  if (error || !data) return { ok: false, error: "Kunne ikke lagre." };
  revalidatePath("/onsker");
  return { ok: true, id: data.id as string };
}

export async function setWishStatus(id: string, status: "active" | "bought" | "archived"): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  await supabase.from("wishes").update({ status }).eq("id", id);
  revalidatePath("/onsker");
  return { ok: true };
}

export async function deleteWish(id: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  await supabase.from("wishes").delete().eq("id", id);
  revalidatePath("/onsker");
  return { ok: true };
}

/** "Sjekk pris nå". Checks that the wish belongs to the household before the server looks it up. */
export async function checkPriceNow(id: string): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("wishes").select(WISH_COLUMNS).eq("id", id).single();
  if (!data) return { ok: false, error: "Fant ikke ønsket." };
  const res = await checkWish(createAdminClient(), data as Wish, profile.id);
  revalidatePath("/onsker");
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    message: `Pris nå: ${Math.round(res.price).toLocaleString("nb-NO")} kr${res.store ? ` hos ${res.store}` : ""}.${res.note ? ` ${res.note}.` : ""}`,
  };
}

/** A price seen in a shop or a flyer. */
export async function addManualPrice(id: string, price: number, store: string): Promise<Result> {
  await requireProfile();
  if (!Number.isFinite(price) || price <= 0) return { ok: false, error: "Skriv inn en pris." };
  const supabase = await createClient();
  const { data: wish } = await supabase.from("wishes").select("lowest_price").eq("id", id).single();
  if (!wish) return { ok: false, error: "Fant ikke ønsket." };
  await supabase.from("price_observations").insert({ wish_id: id, price, store: store.trim() || null, source: "manual" });
  const lowest = wish.lowest_price === null ? price : Math.min(Number(wish.lowest_price), price);
  await supabase
    .from("wishes")
    .update({ last_price: price, last_store: store.trim() || null, last_price_url: null, lowest_price: lowest })
    .eq("id", id);
  revalidatePath("/onsker");
  return { ok: true };
}
