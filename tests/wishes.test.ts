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
    expect(parsePriceAnswer(text)).toEqual({ price: 4990, store: "Elkjøp", url: "https://www.elkjop.no/x" });
    expect(parsePriceAnswer('{"pris": null, "butikk": null, "url": null}')).toEqual({ price: null, store: null, url: null });
    expect(parsePriceAnswer("ingen json")).toBeNull();
  });
});
