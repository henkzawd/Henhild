import { describe, expect, it } from "vitest";
import { durationToMinutes, extractRecipeFromHtml, isSafePublicUrl } from "@/lib/recipes/import";

const page = `<html><head><script type="application/ld+json">
{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"Recipe","name":"Fiskesuppe &amp; brød",
"recipeYield":"4 porsjoner","totalTime":"PT45M","publisher":{"name":"Matbloggen"},
"recipeIngredient":["400 g torsk","2 dl fløte","1 stk purre"],
"recipeInstructions":[{"@type":"HowToStep","text":"Kok kraften."},{"@type":"HowToSection","itemListElement":[{"@type":"HowToStep","text":"Tilsett fisken."}]}]}]}
</script></head></html>`;

describe("extractRecipeFromHtml", () => {
  it("reads a schema.org recipe from JSON-LD", () => {
    const r = extractRecipeFromHtml(page, "https://www.example.no/oppskrift")!;
    expect(r.title).toBe("Fiskesuppe & brød");
    expect(r.base_servings).toBe(4);
    expect(r.total_minutes).toBe(45);
    expect(r.source_name).toBe("Matbloggen");
    expect(r.steps).toEqual(["Kok kraften.", "Tilsett fisken."]);
    expect(r.ingredients[0]).toEqual({ quantity: 400, unit: "g", name: "Torsk", category: "kjott-fisk" });
    expect(r.ingredients[2].category).toBe("frukt-gront");
  });
  it("returns null when there is no recipe", () => {
    expect(extractRecipeFromHtml("<html></html>", "https://example.no")).toBeNull();
  });
});

describe("helpers", () => {
  it("parses ISO durations", () => {
    expect(durationToMinutes("PT1H30M")).toBe(90);
    expect(durationToMinutes("PT0M")).toBeNull();
  });
  it("blocks private addresses", () => {
    expect(isSafePublicUrl("https://www.matprat.no/oppskrifter/x")).toBe(true);
    expect(isSafePublicUrl("http://localhost:3000")).toBe(false);
    expect(isSafePublicUrl("http://192.168.1.1/")).toBe(false);
    expect(isSafePublicUrl("file:///etc/passwd")).toBe(false);
  });
});
