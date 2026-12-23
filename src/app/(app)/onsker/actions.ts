"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { must } from "@/lib/supabase/must";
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
  /** "Trengs innen", YYYY-MM-DD. */
  needed_by: string | null;
};

function clean(v: WishInput) {
  const title = v.title.trim();
  if (!title) return { error: "Skriv hva dere ønsker dere." };
  const url = v.url?.trim() || null;
  if (url && !isSafePublicUrl(url)) return { error: "Lenken ser ikke riktig ut. Den skal starte med https://" };
  const target = v.target_price === null || Number.isNaN(v.target_price) ? null : Math.max(0, Math.round(v.target_price));
  if (!["daily", "weekly", "never"].includes(v.check_frequency)) return { error: "Velg hvor ofte prisen skal sjekkes." };
  const priority = [1, 2, 3].includes(v.priority) ? v.priority : 2;
  const neededBy = v.needed_by && /^\d{4}-\d{2}-\d{2}$/.test(v.needed_by) ? v.needed_by : null;
  return {
    row: {
      title,
      url,
      notes: v.notes?.trim() || null,
      target_price: target,
      check_frequency: v.check_frequency,
      priority,
      needed_by: neededBy,
      // A new date starts the reminders over.
      needed_reminded: null as string | null,
    },
  };
}

/** A new wish gets its first price in the background, which can take a minute, so nobody has to wait for it. */
export async function saveWish(id: string | null, input: WishInput): Promise<Result> {
  const profile = await requireProfile();
  const c = clean(input);
  if (!c.row) return { ok: false, error: c.error! };
  const supabase = await createClient();
  if (id) {
    const { data: before } = await supabase.from("wishes").select("needed_by, needed_reminded").eq("id", id).maybeSingle();
    if (before?.needed_by === c.row.needed_by) c.row.needed_reminded = (before?.needed_reminded as string | null) ?? null;
  }
  const { data, error } = id
    ? await supabase.from("wishes").update(c.row).eq("id", id).select(WISH_COLUMNS).single()
    : await supabase.from("wishes").insert(c.row).select(WISH_COLUMNS).single();
  if (error || !data) return { ok: false, error: "Kunne ikke lagre." };
  const wish = data as Wish;
  if (!id && wish.check_frequency !== "never") {
    after(() => checkWish(createAdminClient(), wish, profile.id).catch((err) => console.error("First price failed", err)));
  }
  revalidatePath("/onsker");
  return { ok: true, id: wish.id };
}

export async function setWishStatus(id: string, status: "active" | "bought" | "archived"): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("wishes").update({ status }).eq("id", id));
  revalidatePath("/onsker");
  return { ok: true };
}

export async function deleteWish(id: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("wishes").delete().eq("id", id));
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
  must(await supabase.from("price_observations").insert({ wish_id: id, price, store: store.trim() || null, source: "manual" }));
  const lowest = wish.lowest_price === null ? price : Math.min(Number(wish.lowest_price), price);
  must(
    await supabase
      .from("wishes")
      .update({ last_price: price, last_store: store.trim() || null, last_price_url: null, lowest_price: lowest })
      .eq("id", id),
  );
  revalidatePath("/onsker");
  return { ok: true };
}
