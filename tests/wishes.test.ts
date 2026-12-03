import { describe, expect, it } from "vitest";
import { extractPriceFromHtml, parsePriceAnswer } from "@/lib/wishes/price";

describe("prices", () => {
  it("reads JSON-LD product prices, including @graph and offer lists", () => {
    const html = `<html><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},
      {"@type":"Product","name":"Barnevogn X","offers":[{"@type":"Offer","price":"7 490,00","priceCurrency":"NOK"}]}]}</script></html>`;
    expect(extractPriceFromHtml(html)).toEqual({ price: 7490, currency: "NOK", name: "Barnevogn X" });
  });

  it("falls back to meta tags and skips other currencies", () => {
    expect(extractPriceFromHtml(`<meta property="product:price:amount" content="1299.00"><meta property="product:price:currency" content="NOK">`)?.price).toBe(1299);
    expect(extractPriceFromHtml(`<script type="application/ld+json">{"@type":"Product","offers":{"price":99,"priceCurrency":"EUR"}}</script>`)).toBeNull();
    expect(extractPriceFromHtml("<p>ingen pris</p>")).toBeNull();
  });

  it("reads Claude's final answer", () => {
    const text = 'Jeg fant flere priser.\n{"pris": 4990, "butikk": "Elkjøp", "url": "https://www.elkjop.no/x"}';
    expect(parsePriceAnswer(text)).toMatchObject({ price: 4990, store: "Elkjøp", url: "https://www.elkjop.no/x" });
    expect(parsePriceAnswer('{"pris": null, "butikk": null, "url": null}')).toMatchObject({ price: null, store: null, url: null });
    expect(parsePriceAnswer("ingen json")).toBeNull();
  });
});

import { judgeDeal, usualFromHistory } from "@/lib/wishes/price";

describe("good price", () => {
  it("reads Prisjakt history from Claude's answer", () => {
    const a = parsePriceAnswer('{"pris": 3990, "butikk": "Komplett", "url": null, "vanlig_pris": "4 990", "laveste_90_dager": 3990, "kilde": "Prisjakt"}');
    expect(a).toMatchObject({ price: 3990, usual: 4990, lowest90: 3990, source: "Prisjakt" });
  });

  it("judges against the usual price and the 3-month low", () => {
    expect(judgeDeal(3990, 4990, 3990, "Prisjakt")).toEqual({ good: true, note: "Laveste pris på 3 måneder, 20 % under vanlig pris (Prisjakt)" });
    expect(judgeDeal(4200, 5000, 3990, null)).toMatchObject({ good: true, note: "16 % under vanlig pris" });
    expect(judgeDeal(4900, 5000, 3990, null).good).toBe(false);
    expect(judgeDeal(5500, 5000, null, null).note).toBe("10 % over vanlig pris");
    expect(judgeDeal(5000, null, null, null)).toEqual({ good: false, note: null });
  });

  it("uses our own history when there is enough of it", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    const at = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
    expect(usualFromHistory([{ price: 100, at: at(1) }], now)).toBeNull();
    expect(usualFromHistory([100, 120, 110, 130, 90].map((p, i) => ({ price: p, at: at(i * 10) })), now)).toEqual({ usual: 110, lowest90: 90 });
  });
});
