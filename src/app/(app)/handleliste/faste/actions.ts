"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { callTool } from "@/lib/mcp/tools";
import { cleanLines, QUICK_ORDER_COLUMNS, scaleLines, type QuickOrder } from "@/lib/shopping/quick-orders";

export type Result = { ok: true; message?: string } | { ok: false; error: string };

export async function saveQuickOrder(id: string | null, form: FormData): Promise<Result> {
  await requireProfile();
  const name = String(form.get("name") ?? "").trim().slice(0, 80);
  const servings = Number(String(form.get("servings") ?? "1").replace(",", "."));
  const ingredients = cleanLines(String(form.get("ingredients") ?? ""));
  if (!name) return { ok: false, error: "Gi den et navn." };
  if (!ingredients.length) return { ok: false, error: "Skriv minst én ingrediens." };
  const row = { name, servings: Number.isFinite(servings) && servings > 0 ? servings : 1, ingredients, note: String(form.get("note") ?? "").trim() || null };
  const supabase = await createClient();
  const { error } = id ? await supabase.from("quick_orders").update(row).eq("id", id) : await supabase.from("quick_orders").insert(row);
  if (error) return { ok: false, error: error.code === "23505" ? "Det finnes allerede en med det navnet." : "Kunne ikke lagre." };
  revalidatePath("/handleliste/faste");
  return { ok: true, message: "Lagret." };
}

export async function deleteQuickOrder(id: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("quick_orders").delete().eq("id", id));
  revalidatePath("/handleliste/faste");
  return { ok: true };
}

export async function orderToList(id: string, portions: number): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("quick_orders").select(QUICK_ORDER_COLUMNS).eq("id", id).single();
  if (!data) return { ok: false, error: "Fant den ikke." };
  const order = data as QuickOrder;
  const p = Number.isFinite(portions) && portions > 0 ? portions : Number(order.servings);
  const res = await callTool({ admin: createAdminClient(), householdId: profile.household_id, userId: profile.id }, "legg_til_varer", {
    varer: scaleLines(order.ingredients, p / Number(order.servings)),
  });
  if (res.isError) return { ok: false, error: "Kunne ikke legge på listen." };
  revalidatePath("/handleliste");
  return { ok: true, message: `Ingrediensene til ${p} ${p === 1 ? "porsjon" : "porsjoner"} er på handlelisten.` };
}
