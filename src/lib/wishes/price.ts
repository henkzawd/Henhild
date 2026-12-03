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

/** Reads the last {...} in Claude's answer: {"pris": 1234, "butikk": "...", "url": "..."}. */
export function parsePriceAnswer(text: string): { price: number | null; store: string | null; url: string | null } | null {
  const matches = [...text.matchAll(/\{[^{}]*"pris"[^{}]*\}/g)];
  const last = matches[matches.length - 1]?.[0];
  if (!last) return null;
  try {
    const o = JSON.parse(last) as Record<string, unknown>;
    const price = toNumber(o.pris);
    return {
      price: price !== null && price > 0 ? price : null,
      store: typeof o.butikk === "string" && o.butikk.trim() ? o.butikk.trim().slice(0, 80) : null,
      url: typeof o.url === "string" && /^https?:\/\//.test(o.url) ? o.url.slice(0, 500) : null,
    };
  } catch {
    return null;
  }
}
