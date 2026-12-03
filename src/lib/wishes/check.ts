import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isSafePublicUrl } from "@/lib/recipes/import";
import { sendPush } from "@/lib/push/server";
import { AI_MODEL_LIGHT, hasAnthropicKey } from "@/lib/ai/config";
import { AiUnavailable, aiSession } from "@/lib/ai/run";
import { extractPriceFromHtml, parsePriceAnswer } from "./price";

export type Wish = {
  id: string;
  household_id: string;
  title: string;
  url: string | null;
  notes: string | null;
  target_price: number | null;
  check_frequency: "daily" | "weekly" | "never";
  last_checked_at: string | null;
  last_price: number | null;
  last_store: string | null;
  last_price_url: string | null;
  lowest_price: number | null;
  last_alerted_price: number | null;
  check_error: string | null;
  status: "active" | "bought" | "archived";
};

export const WISH_COLUMNS =
  "id, household_id, title, url, notes, target_price, check_frequency, last_checked_at, last_price, last_store, last_price_url, lowest_price, last_alerted_price, check_error, status";

export function isDue(w: Wish, now: Date) {
  if (w.status !== "active" || w.check_frequency === "never") return false;
  if (!w.last_checked_at) return true;
  const hours = (now.getTime() - Date.parse(w.last_checked_at)) / 3_600_000;
  return w.check_frequency === "daily" ? hours >= 20 : hours >= 6.5 * 24;
}

async function priceFromPage(url: string) {
  if (!isSafePublicUrl(url)) return null;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        Accept: "text/html",
        "Accept-Language": "nb-NO,nb;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return extractPriceFromHtml((await res.text()).slice(0, 4_000_000));
  } catch {
    return null;
  }
}

/** Claude searches Norwegian shops for today's lowest price. Uses the cheaper model and at most 5 searches. */
async function priceFromClaude(admin: SupabaseClient, wish: Wish, userId: string | null) {
  const { client, record } = await aiSession(admin, { householdId: wish.household_id, userId, feature: "price" });
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: [
        `Finn laveste pris i dag i norske nettbutikker for: ${wish.title}.`,
        wish.notes ? `Detaljer: ${wish.notes}` : "",
        wish.url ? `Produktside vi har lagret: ${wish.url}` : "",
        "Bruk gjerne prisjakt.no og store norske butikker. Bare nye varer som kan leveres i Norge, pris i kroner med mva.",
        "Det må være samme produkt (samme modell/variant). Finner du det ikke sikkert, svar med null.",
        'Avslutt med nøyaktig én linje JSON: {"pris": tall eller null, "butikk": "navn" eller null, "url": "lenke" eller null}',
      ]
        .filter(Boolean)
        .join("\n"),
    },
  ];
  let text = "";
  for (let turn = 0; turn < 3; turn++) {
    const response = await client.messages.create({
      model: AI_MODEL_LIGHT,
      max_tokens: 8000,
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }],
      messages,
    });
    await record(response.usage, response.model);
    text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    if (response.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: response.content });
  }
  return parsePriceAnswer(text);
}

const kr = (n: number) => `${Math.round(n).toLocaleString("nb-NO")} kr`;

/**
 * Checks one wish: first the product page itself (free), then Claude's web search.
 * Saves the price in the history and sends a push when it reaches the target or drops clearly.
 */
export async function checkWish(admin: SupabaseClient, wish: Wish, userId: string | null = null) {
  let found: { price: number; store: string | null; url: string | null; source: "auto" | "claude" } | null = null;
  let error: string | null = null;

  if (wish.url) {
    const page = await priceFromPage(wish.url);
    if (page) found = { price: page.price, store: new URL(wish.url).hostname.replace(/^www\./, ""), url: wish.url, source: "auto" };
  }
  if (!found && hasAnthropicKey()) {
    try {
      const answer = await priceFromClaude(admin, wish, userId);
      if (answer?.price) found = { price: answer.price, store: answer.store, url: answer.url, source: "claude" };
      else error = "Fant ikke en sikker pris.";
    } catch (err) {
      error = err instanceof AiUnavailable ? err.message : "Prissøket feilet. Prøver igjen neste gang.";
    }
  } else if (!found) {
    error = wish.url ? "Fant ikke prisen på siden." : "Legg inn en lenke til produktet, eller slå på Claude for prissøk.";
  }

  const now = new Date().toISOString();
  if (!found) {
    await admin.from("wishes").update({ last_checked_at: now, check_error: error }).eq("id", wish.id);
    return { ok: false as const, error: error ?? "Fant ingen pris." };
  }

  await admin.from("price_observations").insert({
    household_id: wish.household_id,
    wish_id: wish.id,
    price: found.price,
    store: found.store,
    url: found.url,
    source: found.source,
  });

  const previousLowest = wish.lowest_price === null ? null : Number(wish.lowest_price);
  const lowest = previousLowest === null ? found.price : Math.min(previousLowest, found.price);
  const update: Record<string, unknown> = {
    last_checked_at: now,
    last_price: found.price,
    last_store: found.store,
    last_price_url: found.url,
    lowest_price: lowest,
    check_error: null,
  };

  const target = wish.target_price === null ? null : Number(wish.target_price);
  const alerted = wish.last_alerted_price === null ? null : Number(wish.last_alerted_price);
  const hitTarget = target !== null && found.price <= target;
  const bigDrop = previousLowest !== null && found.price <= previousLowest * 0.9;
  if ((hitTarget || bigDrop) && (alerted === null || found.price < alerted)) {
    const { data: members } = await admin.from("profiles").select("id").eq("household_id", wish.household_id);
    await sendPush(
      admin,
      (members ?? []).map((m) => m.id as string),
      {
        title: hitTarget ? "Prisvarsel: under målprisen" : "Prisvarsel: prisen har falt",
        body: `${wish.title}: ${kr(found.price)}${found.store ? ` hos ${found.store}` : ""}${target !== null ? ` (mål ${kr(target)})` : ""}`,
        url: `/onsker?onske=${wish.id}`,
        tag: `pris-${wish.id}`,
      },
    );
    update.last_alerted_price = found.price;
  }
  await admin.from("wishes").update(update).eq("id", wish.id);
  return { ok: true as const, price: found.price, store: found.store };
}
