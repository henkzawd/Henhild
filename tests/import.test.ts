import { describe, expect, it } from "vitest";
import { durationToMinutes, extractRecipeFromHtml, isComplete, isSafePublicUrl, pageText, pageTitle } from "@/lib/recipes/import";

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

describe("half-filled recipe data", () => {
  const blog = `<html><head><meta property="og:image" content="https://www.blogg.no/bilde.jpg">
<title>One pot-pasta | Bloggen</title>
<script type="application/ld+json">{"@type":"Recipe","name":"ONE POT-PASTA MED SALSICCIA","description":"recipe_description","recipeIngredient":[],"recipeInstructions":""}</script>
</head><body><nav><a href="/">Hjem</a></nav><script>var x = 1;</script>
<h1>One pot-pasta</h1><h3>Ingredienser</h3><ul class="ingredients"><li>400 g <b>salsiccia</b></li><li>1 pk tortellini &#8211; fersk</li></ul>
<ol><li>Brun pølsen.</li><li>Kok alt sammen.</li></ol><footer>Kontakt</footer></body></html>`;
  it("ignores template text and tidies a shouted title", () => {
    const r = extractRecipeFromHtml(blog, "https://www.blogg.no/x")!;
    expect(r.title).toBe("One pot-pasta med salsiccia");
    expect(r.description).toBeNull();
    expect(r.image_url).toBe("https://www.blogg.no/bilde.jpg");
    expect(isComplete(r)).toBe(false);
  });
  it("gives Claude the readable text of the page", () => {
    const text = pageText(blog);
    expect(text).toContain("- 400 g salsiccia");
    expect(text).toContain("- 1 pk tortellini – fersk");
    expect(text).toContain("- Kok alt sammen.");
    expect(text).not.toContain("var x");
    expect(text).not.toContain("Hjem");
    expect(text).not.toContain("Kontakt");
    expect(pageTitle(blog)).toBe("One pot-pasta | Bloggen");
  });
});
