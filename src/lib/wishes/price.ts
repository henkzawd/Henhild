/** Finds the price on a product page, from the structured data most Norwegian web shops publish. */

export type PageOffer = { price: number; currency: string | null; name: string | null };

function toNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v !== "string") return null;
  const s = v.replace(/\s| |kr|,-/gi, "").replace(/,(\d{1,2})$/, ".$1").replace(/,/g, "");
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

function* walk(node: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(node)) for (const n of node) yield* walk(n);
  else if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    yield o;
    if (o["@graph"]) yield* walk(o["@graph"]);
  }
}

const isType = (o: Record<string, unknown>, t: string) =>
  o["@type"] === t || (Array.isArray(o["@type"]) && (o["@type"] as unknown[]).includes(t));

export function extractPriceFromHtml(html: string): PageOffer | null {
  const blocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const [, json] of blocks) {
    let data: unknown;
    try {
      data = JSON.parse(json.trim());
    } catch {
      continue;
    }
    for (const o of walk(data)) {
      if (!isType(o, "Product")) continue;
      const name = typeof o.name === "string" ? o.name : null;
      for (const offer of walk(o.offers)) {
        const price = toNumber(offer.price) ?? toNumber(offer.lowPrice);
        const currency = typeof offer.priceCurrency === "string" ? offer.priceCurrency : null;
        if (price !== null && price > 0 && (!currency || currency === "NOK")) return { price, currency, name };
      }
    }
  }
  const meta = (prop: string) =>
    html.match(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"))?.[1] ??
    html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name|itemprop)=["']${prop}["']`, "i"))?.[1] ??
    null;
  const price = toNumber(meta("product:price:amount") ?? meta("og:price:amount") ?? meta("price"));
  const currency = meta("product:price:currency") ?? meta("og:price:currency") ?? meta("priceCurrency");
  if (price !== null && price > 0 && (!currency || currency === "NOK")) {
    return { price, currency, name: meta("og:title") };
  }
  return null;
}

export type PriceAnswer = {
  price: number | null;
  store: string | null;
  url: string | null;
  usual: number | null;
  lowest90: number | null;
  source: string | null;
};

/**
 * Reads the last {...} in Claude's answer:
 * {"pris": 1234, "butikk": "...", "url": "...", "vanlig_pris": 1500, "laveste_90_dager": 1199, "kilde": "Prisjakt"}.
 */
export function parsePriceAnswer(text: string): PriceAnswer | null {
  const matches = [...text.matchAll(/\{[^{}]*"pris"[^{}]*\}/g)];
  const last = matches[matches.length - 1]?.[0];
  if (!last) return null;
  try {
    const o = JSON.parse(last) as Record<string, unknown>;
    const positive = (v: unknown) => {
      const n = toNumber(v);
      return n !== null && n > 0 ? n : null;
    };
    const s = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
    return {
      price: positive(o.pris),
      store: s(o.butikk, 80),
      url: typeof o.url === "string" && /^https?:\/\//.test(o.url) ? o.url.slice(0, 500) : null,
      usual: positive(o.vanlig_pris),
      lowest90: positive(o.laveste_90_dager),
      source: s(o.kilde, 40),
    };
  } catch {
    return null;
  }
}

/**
 * Whether a price is objectively good: compared with the usual price (from Prisjakt, or else our own
 * history) and the lowest price in the last three months.
 */
export function judgeDeal(price: number, usual: number | null, lowest90: number | null, source: string | null) {
  const from = source ? ` (${source})` : "";
  if (lowest90 !== null && price <= lowest90) {
    const under = usual ? Math.round((1 - price / usual) * 100) : 0;
    return { good: true, note: `Laveste pris på 3 måneder${under >= 5 ? `, ${under} % under vanlig pris` : ""}${from}` };
  }
  if (usual !== null) {
    const under = Math.round((1 - price / usual) * 100);
    if (under >= 15) return { good: true, note: `${under} % under vanlig pris${from}` };
    if (under >= 5) return { good: false, note: `${under} % under vanlig pris${from}` };
    if (under <= -5) return { good: false, note: `${-under} % over vanlig pris${from}` };
    return { good: false, note: `Omtrent vanlig pris${from}` };
  }
  return { good: false, note: null };
}

/** Typical price from our own observations: the median of the last 90 days, when there are enough. */
export function usualFromHistory(prices: { price: number; at: string }[], now: Date) {
  const since = now.getTime() - 90 * 86_400_000;
  const recent = prices.filter((p) => Date.parse(p.at) >= since).map((p) => p.price).sort((a, b) => a - b);
  if (recent.length < 4) return null;
  return { usual: recent[Math.floor(recent.length / 2)], lowest90: recent[0] };
}
