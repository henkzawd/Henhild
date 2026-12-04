import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isSafePublicUrl } from "@/lib/recipes/import";
import { sendPush } from "@/lib/push/server";
import { AI_MODEL_LIGHT, hasAnthropicKey } from "@/lib/ai/config";
import { AiUnavailable, aiSession } from "@/lib/ai/run";
import { todayInOslo } from "@/lib/dates";
import { checkDailyBecauseNeeded } from "./needed";
import { extractPriceFromHtml, judgeDeal, parsePriceAnswer, usualFromHistory } from "./price";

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
  priority: number;
  usual_price: number | null;
  lowest_90d: number | null;
  history_source: string | null;
  history_checked_at: string | null;
  deal_note: string | null;
  alerted_at: string | null;
  needed_by: string | null;
  needed_reminded: string | null;
};

export const WISH_COLUMNS =
  "id, household_id, title, url, notes, target_price, check_frequency, last_checked_at, last_price, last_store, last_price_url, lowest_price, last_alerted_price, check_error, status, priority, usual_price, lowest_90d, history_source, history_checked_at, deal_note, alerted_at, needed_by, needed_reminded";

export function isDue(w: Wish, now: Date) {
  if (w.status !== "active" || w.check_frequency === "never") return false;
  if (!w.last_checked_at) return true;
  const hours = (now.getTime() - Date.parse(w.last_checked_at)) / 3_600_000;
  // Close to "Trengs innen", the price is checked every day.
  const daily = w.check_frequency === "daily" || checkDailyBecauseNeeded(w.needed_by, todayInOslo(now));
  return daily ? hours >= 20 : hours >= 6.5 * 24;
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

/**
 * Claude looks the product up on Prisjakt (and Norwegian shops): today's lowest price, the usual price
 * over the last three months and the lowest in that period. Uses the cheaper model and a few searches.
 */
async function priceFromClaude(admin: SupabaseClient, wish: Wish, userId: string | null) {
  const { client, record } = await aiSession(admin, { householdId: wish.household_id, userId, feature: "price" });
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: [
        `Finn laveste pris i dag i norske nettbutikker for: ${wish.title}.`,
        wish.notes ? `Detaljer: ${wish.notes}` : "",
        wish.url ? `Produktside vi har lagret: ${wish.url}` : "",
        "Finn produktet på prisjakt.no og les prishistorikken der (prisgrafen / «Prishistorikk»). Sjekk også prisvarsel.no hvis",
        "Prisjakt ikke har det. Bare nye varer som kan leveres i Norge, pris i kroner med mva.",
        "Det må være samme produkt (samme modell/variant). Finner du det ikke sikkert, bruk null.",
        "vanlig_pris = typisk laveste pris de siste ca. 3 månedene (ikke førpris eller veiledende pris).",
        "laveste_90_dager = laveste pris i samme periode.",
        'Avslutt med nøyaktig én linje JSON: {"pris": tall eller null, "butikk": "navn" eller null, "url": "lenke" eller null, "vanlig_pris": tall eller null, "laveste_90_dager": tall eller null, "kilde": "Prisjakt" eller "Prisvarsel" eller null}',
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
      tools: [
        { type: "web_search_20260209", name: "web_search", max_uses: 4 },
        { type: "web_fetch_20260209", name: "web_fetch", max_uses: 3 },
      ],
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

const HISTORY_EVERY_DAYS = 7;

/**
 * Checks one wish. The product page is read every time (free). About once a week, or when the page
 * has no price, Claude also looks up Prisjakt's price history, so a good price is measured against
 * what the product usually costs. Saves the price and sends a push when it is objectively good or
 * at the target.
 */
export async function checkWish(admin: SupabaseClient, wish: Wish, userId: string | null = null, forceHistory = false) {
  const now = new Date();
  let found: { price: number; store: string | null; url: string | null; source: "auto" | "claude" } | null = null;
  let history: { usual: number | null; lowest90: number | null; source: string | null } | null = null;
  let error: string | null = null;

  if (wish.url) {
    const page = await priceFromPage(wish.url);
    if (page) found = { price: page.price, store: new URL(wish.url).hostname.replace(/^www\./, ""), url: wish.url, source: "auto" };
  }

  const historyStale =
    !wish.history_checked_at || now.getTime() - Date.parse(wish.history_checked_at) > HISTORY_EVERY_DAYS * 86_400_000;
  if ((!found || historyStale || forceHistory) && hasAnthropicKey()) {
    try {
      const answer = await priceFromClaude(admin, wish, userId);
      if (answer) {
        history = { usual: answer.usual, lowest90: answer.lowest90, source: answer.source };
        // Prisjakt shows the lowest price across shops; use it when it beats the saved page.
        if (answer.price && (!found || answer.price < found.price)) {
          found = { price: answer.price, store: answer.store, url: answer.url, source: "claude" };
        }
      }
      if (!found) error = "Fant ikke en sikker pris.";
    } catch (err) {
      if (!found) error = err instanceof AiUnavailable ? err.message : "Prissøket feilet. Prøver igjen neste gang.";
    }
  } else if (!found) {
    error = wish.url ? "Fant ikke prisen på siden." : "Legg inn en lenke til produktet, eller slå på Claude for prissøk.";
  }

  if (!found) {
    await admin.from("wishes").update({ last_checked_at: now.toISOString(), check_error: error }).eq("id", wish.id);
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

  const update: Record<string, unknown> = {
    last_checked_at: now.toISOString(),
    last_price: found.price,
    last_store: found.store,
    last_price_url: found.url,
    lowest_price: wish.lowest_price === null ? found.price : Math.min(Number(wish.lowest_price), found.price),
    check_error: null,
  };
  if (history) {
    update.history_checked_at = now.toISOString();
    update.usual_price = history.usual;
    update.lowest_90d = history.lowest90;
    update.history_source = history.source;
  }

  // Compare with Prisjakt's history, or with our own when Prisjakt had nothing.
  let usual = history ? history.usual : wish.usual_price === null ? null : Number(wish.usual_price);
  let lowest90 = history ? history.lowest90 : wish.lowest_90d === null ? null : Number(wish.lowest_90d);
  let source = history ? history.source : wish.history_source;
  if (usual === null) {
    const { data: obs } = await admin.from("price_observations").select("price, observed_at").eq("wish_id", wish.id);
    const own = usualFromHistory((obs ?? []).map((o) => ({ price: Number(o.price), at: o.observed_at as string })), now);
    if (own) {
      usual = own.usual;
      lowest90 = own.lowest90;
      source = "egen historikk";
    }
  }
  const deal = judgeDeal(found.price, usual, lowest90, source);
  update.deal_note = deal.note;

  const target = wish.target_price === null ? null : Number(wish.target_price);
  const hitTarget = target !== null && found.price <= target;
  const alerted = wish.last_alerted_price === null ? null : Number(wish.last_alerted_price);
  const longAgo = !wish.alerted_at || now.getTime() - Date.parse(wish.alerted_at) > 14 * 86_400_000;
  if ((hitTarget || deal.good) && (alerted === null || found.price < alerted || longAgo)) {
    const { data: members } = await admin.from("profiles").select("id").eq("household_id", wish.household_id);
    await sendPush(
      admin,
      (members ?? []).map((m) => m.id as string),
      {
        title: hitTarget ? "Prisvarsel: under målprisen" : "Prisvarsel: god pris nå",
        body: `${wish.title}: ${kr(found.price)}${found.store ? ` hos ${found.store}` : ""}${deal.note ? `. ${deal.note}` : ""}`,
        url: `/onsker?onske=${wish.id}`,
        tag: `pris-${wish.id}`,
      },
    );
    update.last_alerted_price = found.price;
    update.alerted_at = now.toISOString();
  }
  await admin.from("wishes").update(update).eq("id", wish.id);
  return { ok: true as const, price: found.price, store: found.store, note: deal.note };
}
