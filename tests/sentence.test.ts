import { describe, expect, it } from "vitest";
import { looksLikeSentence } from "@/lib/shopping/parse-input";

describe("looksLikeSentence", () => {
  it.each(["melk", "melk, 2 brød og 500 g kjøttdeig", "egg x12", "1.5 l melk, gresk yoghurt", "grønn smoothie", "bleier str 4"])("a list: %s", (t) =>
    expect(looksLikeSentence(t)).toBe(false),
  );
  it.each([
    "Trenger grønn smoothie til helgen. Spinat, eple, gresk yoghurt, frossen mango, eplejuice, stor mengde",
    "Nok til å fylle en 2l sage blender",
    "fjern melk",
    "vi har egg",
    "Middag fredag: taco",
  ])("a message: %s", (t) => expect(looksLikeSentence(t)).toBe(true));
});
