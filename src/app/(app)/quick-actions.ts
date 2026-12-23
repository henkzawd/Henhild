"use server";

import { revalidatePath } from "next/cache";
import Anthropic from "@anthropic-ai/sdk";
import { requireProfile } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAnthropicKey } from "@/lib/ai/config";
import { AiUnavailable } from "@/lib/ai/run";
import { addRecipeFromLink, quickAdd, type FollowUp, type QuickAnswer, type QuickQuestion, type SaveOrder } from "@/lib/ai/quick";
import { QUICK_ORDER_COLUMNS, scaleLines, type QuickOrder } from "@/lib/shopping/quick-orders";
import { callTool } from "@/lib/mcp/tools";
import { undoQuick } from "@/lib/quick/undo";

export type QuickResult =
  | { ok: true; message: string; followUp?: FollowUp | null; answer?: string | null; undoId?: string | null }
  | { ok: false; error: string }
  | { ok: "ask"; questions: QuickQuestion[] };

/** The "+" box on I dag: shopping items, tasks and wishes from one sentence. */
export async function quickAddAnything(text: string, answers: QuickAnswer[] = []): Promise<QuickResult> {
  const profile = await requireProfile();
  const input = text.trim().slice(0, 1000);
  if (!input) return { ok: false, error: "Skriv noe først." };
  const admin = createAdminClient();
  const ctx = { householdId: profile.household_id, userId: profile.id, firstName: profile.display_name.split(" ")[0] };

  // "legg til oppskrift https://…": straight to the recipes, without asking Claude what is meant.
  const links = input.match(/https?:\/\/\S+/g) ?? [];
  if (links.length === 1 && /oppskrift/i.test(input) && input.replace(links[0], "").trim().split(/\s+/).length <= 6) {
    const message = await addRecipeFromLink(admin, ctx, links[0].replace(/[.,;:!?)»"']+$/, ""));
    const sentence = `${message.charAt(0).toUpperCase()}${message.slice(1)}.`;
    if (message.startsWith("klarte ikke")) return { ok: false, error: sentence };
    revalidatePath("/", "layout");
    return { ok: true, message: sentence };
  }

  let done: string[];
  let followUp: FollowUp | null = null;
  let answer: string | null = null;
  let undoId: string | null = null;
  try {
    if (!hasAnthropicKey()) throw new AiUnavailable("");
    const res = await quickAdd(
      admin,
      ctx,
      input,
      answers.slice(0, 3).map((a) => ({ sporsmal: a.sporsmal.slice(0, 200), svar: a.svar.slice(0, 300) })),
    );
    if (res.questions) return { ok: "ask", questions: res.questions };
    done = res.done;
    followUp = res.followUp;
    answer = res.answer;
    undoId = res.undoId;
  } catch (err) {
    if (!(err instanceof AiUnavailable) && !(err instanceof Anthropic.APIError)) throw err;
    if (err instanceof AiUnavailable && err.message) return { ok: false, error: err.message };
    if (err instanceof Anthropic.APIError) {
      console.error("Quick add: Claude failed", err.status, err.message);
      // Changes and questions need Claude; say why it failed instead of quietly doing something simpler.
      if (/^(fjern|slett|bytt|flytt|hva|hvor|hvilke)\b/i.test(input) || input.split(/\s+/).length > 8) {
        return { ok: false, error: aiErrorMessage(err) };
      }
    }
    // Without Claude: a saved fast order by name ("2 smoothie"), otherwise everything goes on the shopping list.
    const { data: orders } = await admin.from("quick_orders").select(QUICK_ORDER_COLUMNS).eq("household_id", ctx.householdId);
    const m = input.match(/^(\d+)?\s*(?:porsjon(?:er)?\s+)?(.+)$/i);
    const order = ((orders ?? []) as QuickOrder[]).find((o) => o.name.toLowerCase() === m?.[2].trim().toLowerCase());
    if (order) {
      const portions = m?.[1] ? Number(m[1]) : Number(order.servings);
      const res = await callTool({ admin, householdId: ctx.householdId, userId: ctx.userId }, "legg_til_varer", {
        varer: scaleLines(order.ingredients, portions / Number(order.servings)),
      });
      if (res.isError) return { ok: false, error: "Kunne ikke legge til varene. Prøv igjen." };
      revalidatePath("/", "layout");
      return { ok: true, message: `La ingrediensene til ${order.name.toLowerCase()} (${portions} porsjoner).` };
    }
    if (/^(fjern|slett|bytt|flytt)\b/i.test(input)) return { ok: false, error: "Å fjerne, bytte og flytte ting krever at Claude er slått på." };
    const items = input.split(/,|\bog\b|\n/).map((s) => s.trim()).filter(Boolean);
    const res = await callTool({ admin, householdId: ctx.householdId, userId: ctx.userId }, "legg_til_varer", { varer: items });
    if (res.isError) return { ok: false, error: "Kunne ikke legge til varene. Prøv igjen." };
    done = [`la ${items.length} ${items.length === 1 ? "vare" : "varer"} på handlelisten`];
  }
  revalidatePath("/", "layout");
  if (!done.length && !answer) return { ok: false, error: "Fant ingenting å gjøre. Prøv å skrive det litt annerledes." };
  const sentence = done.length > 1 ? `${done.slice(0, -1).join(", ")} og ${done[done.length - 1]}` : (done[0] ?? "");
  return { ok: true, message: sentence ? `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.` : "", followUp, answer, undoId };
}

/** Plain words for why Claude didn't answer, with the code so it can be looked into. */
function aiErrorMessage(err: InstanceType<typeof Anthropic.APIError>) {
  const code = `(feilkode ${err.status ?? "ukjent"}: ${String(err.message).slice(0, 160)})`;
  if (err.status === 401 || err.status === 403) return `Nøkkelen til Claude virker ikke. ${code}`;
  if (err.status === 429 || err.status === 529 || (err.status ?? 0) >= 500) return `Claude er opptatt akkurat nå. Prøv igjen om litt. ${code}`;
  if (/credit|billing|balance/i.test(String(err.message))) return `Claude-kontoen til appen er tom for kreditt. ${code}`;
  return `Claude kunne ikke svare. ${code}`;
}

/** "Angre" right after the box changed something. */
export async function undoQuickAdd(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const profile = await requireProfile();
  const res = await undoQuick(createAdminClient(), { householdId: profile.household_id, userId: profile.id }, id);
  if (res.ok) revalidatePath("/", "layout");
  return res;
}

/** "Ja, lagre" after Claude made something new, e.g. a green smoothie: kept as a fast order. */
export async function saveSuggestedOrder(order: SaveOrder): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const profile = await requireProfile();
  const name = order.navn.trim().slice(0, 80);
  const ingredients = order.ingredienser.map((i) => i.trim()).filter(Boolean).slice(0, 40);
  if (!name || !ingredients.length) return { ok: false, error: "Mangler navn eller varer." };
  const admin = createAdminClient();
  const row = { name, servings: order.porsjoner > 0 ? order.porsjoner : 1, ingredients };
  const { data: existing } = await admin
    .from("quick_orders")
    .select("id")
    .eq("household_id", profile.household_id)
    .ilike("name", name.replace(/[%_\\]/g, "\\$&"))
    .maybeSingle();
  const { error } = existing
    ? await admin.from("quick_orders").update(row).eq("id", existing.id)
    : await admin.from("quick_orders").insert({ ...row, household_id: profile.household_id, created_by: profile.id });
  if (error) return { ok: false, error: "Kunne ikke lagre." };
  revalidatePath("/handleliste", "layout");
  return { ok: true, message: `«${name}» er lagret som fast bestilling.` };
}

/** The shopping list's own field: a fast order typed by name ("grønn smoothie", "2 grønn smoothie"). */
export async function addFastOrderByName(text: string): Promise<{ ok: true; message: string } | { ok: false }> {
  const profile = await requireProfile();
  const admin = createAdminClient();
  const m = text.trim().match(/^(\d+)?\s*(?:porsjon(?:er)?\s+)?(.+)$/i);
  if (!m) return { ok: false };
  const { data } = await admin.from("quick_orders").select(QUICK_ORDER_COLUMNS).eq("household_id", profile.household_id);
  const order = ((data ?? []) as QuickOrder[]).find((o) => o.name.toLowerCase() === m[2].trim().toLowerCase());
  if (!order) return { ok: false };
  const portions = m[1] ? Number(m[1]) : Number(order.servings);
  const res = await callTool({ admin, householdId: profile.household_id, userId: profile.id }, "legg_til_varer", {
    varer: scaleLines(order.ingredients, portions / Number(order.servings)),
  });
  if (res.isError) return { ok: false };
  revalidatePath("/", "layout");
  return { ok: true, message: `La ingrediensene til ${order.name.toLowerCase()} (${portions} ${portions === 1 ? "porsjon" : "porsjoner"}).` };
}
