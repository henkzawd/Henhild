import { describe, expect, it } from "vitest";
import { searchRecipes } from "@/lib/recipes/search";

const list = [
  { title: "Fiskesuppe", keywords: "Torsk Crème fraîche fisk" },
  { title: "Kremet gryte", keywords: "Kyllingfilet Kokosmelk" },
  { title: "Kylling i ovn", keywords: "Løk Blåbær" },
];
const find = (q: string) => searchRecipes(list, q).map((r) => r.title);

describe("search in recipes", () => {
  it("shows everything in the same order without a search", () => {
    expect(find("  ")).toEqual(list.map((r) => r.title));
  });
  it("finds names first, then ingredients", () => {
    expect(find("KYLLING")).toEqual(["Kylling i ovn", "Kremet gryte"]);
  });
  it("needs every word, ignores accents and handles æøå", () => {
    expect(find("suppe torsk")).toEqual(["Fiskesuppe"]);
    expect(find("creme fraiche")).toEqual(["Fiskesuppe"]);
    expect(find("løk blåbær")).toEqual(["Kylling i ovn"]);
    expect(find("kylling torsk")).toEqual([]);
  });
});
