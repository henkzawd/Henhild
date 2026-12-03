import { describe, expect, it } from "vitest";
import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import { describePortions, formatQuantity, scaleFactor, scaleQuantity } from "@/lib/recipes/servings";
import { categorize } from "@/lib/shopping/categorize";

describe("parseIngredientLine", () => {
  it("reads quantity, unit and name", () => {
    expect(parseIngredientLine("2 dl matfløte")).toEqual({ quantity: 2, unit: "dl", name: "Matfløte" });
    expect(parseIngredientLine("400 g kjøttdeig")).toEqual({ quantity: 400, unit: "g", name: "Kjøttdeig" });
  });
  it("handles fractions, decimals and mixed numbers", () => {
    expect(parseIngredientLine("1/2 boks hakkede tomater").quantity).toBe(0.5);
    expect(parseIngredientLine("½ ts salt")).toEqual({ quantity: 0.5, unit: "ts", name: "Salt" });
    expect(parseIngredientLine("1,5 dl ris").quantity).toBe(1.5);
    expect(parseIngredientLine("1 1/2 dl melk").quantity).toBe(1.5);
  });
  it("handles lines without quantity or unit", () => {
    expect(parseIngredientLine("salt og pepper")).toEqual({ quantity: null, unit: null, name: "Salt og pepper" });
    expect(parseIngredientLine("2 løk")).toEqual({ quantity: 2, unit: null, name: "Løk" });
  });
  it("does not treat a lone unit word as a unit", () => {
    expect(parseIngredientLine("1 boks")).toEqual({ quantity: 1, unit: null, name: "Boks" });
  });
});

describe("servings", () => {
  it("baseline is 2 adults + 1 child", () => {
    expect(scaleFactor(2.5, 2, 1)).toBe(1);
    expect(scaleFactor(2.5, 4, 2)).toBe(2);
  });
  it("rounds count units to halves and grams sensibly", () => {
    expect(scaleQuantity(1, 1.4, "boks")).toBe(1.5);
    expect(scaleQuantity(500, 1.2, "g")).toBe(600);
    expect(scaleQuantity(2, 1.5, "dl")).toBe(3);
    expect(scaleQuantity(null, 2, "stk")).toBeNull();
  });
  it("formats quantities in Norwegian", () => {
    expect(formatQuantity(0.5, "boks")).toBe("½ boks");
    expect(formatQuantity(1.5, "stk")).toBe("1½ stk");
    expect(formatQuantity(400, "g")).toBe("400 g");
    expect(describePortions(2, 1)).toBe("2 voksne + 1 barn");
  });
});

describe("categorize", () => {
  it("puts common items in the right section", () => {
    expect(categorize("Lettmelk")).toBe("meieri");
    expect(categorize("Kyllingfilet")).toBe("kjott-fisk");
    expect(categorize("Bleier str 4")).toBe("baby");
    expect(categorize("Avokado")).toBe("frukt-gront");
    expect(categorize("Kokosmelk")).toBe("torrvarer");
    expect(categorize("Noe helt ukjent")).toBe("annet");
  });
});

describe("categorize edge cases", () => {
  it("prefers the longest keyword", () => {
    expect(categorize("Frosne erter")).toBe("frys");
    expect(categorize("Basmatiris")).toBe("torrvarer");
  });
});

import { addDays, mondayOf, weekNumber } from "@/lib/dates";

describe("week helpers", () => {
  it("finds Monday and week numbers", () => {
    expect(mondayOf("2026-12-03")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(mondayOf("2026-11-30")).toBe("2026-11-30");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(weekNumber("2026-12-03")).toBe(49);
    expect(weekNumber("2027-01-01")).toBe(53);
  });
});

import { supabaseOrigin } from "@/lib/supabase/url";

describe("supabaseOrigin", () => {
  it("strips a copied API path", () => {
    expect(supabaseOrigin("https://abc.supabase.co/rest/v1/")).toBe("https://abc.supabase.co");
    expect(supabaseOrigin(" https://abc.supabase.co ")).toBe("https://abc.supabase.co");
    expect(supabaseOrigin(undefined)).toBeUndefined();
  });
});

import { describeTime } from "@/lib/recipes/time";

describe("describeTime", () => {
  it("classifies hands-on vs waiting", () => {
    expect(describeTime(20, 20)?.kind).toBe("aktiv");
    expect(describeTime(150, 20)).toMatchObject({ kind: "passiv", waiting: 130 });
    expect(describeTime(40, 20)?.kind).toBe("blandet");
    expect(describeTime(null, 10)).toBeNull();
  });
});

import { costNok } from "@/lib/ai/run";

describe("AI cost", () => {
  it("prices tokens and web searches in NOK", () => {
    // 10k in, 2k out, 3 searches: (0.04 + 0.04 + 0.03) USD × 11
    expect(costNok({ input_tokens: 10_000, output_tokens: 2_000, server_tool_use: { web_search_requests: 3 } })).toBeCloseTo(1.21, 2);
  });
});
