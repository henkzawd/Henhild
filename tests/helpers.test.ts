import { describe, expect, it } from "vitest";
import { pickByName } from "@/lib/mcp/pick";
import { mayAsk } from "@/lib/quick/changes";
import { withoutBought } from "@/lib/shopping/bought";
import { mergeItems, parseQuickInput } from "@/lib/shopping/parse-input";
import { upcomingCharge } from "@/lib/subscriptions";
import { allRows } from "@/lib/supabase/all-rows";

const pick = (names: string[], wanted: string) => pickByName(names, (n) => n, wanted);

describe("finding what a name points at", () => {
  it("takes the exact name, or the only one with the whole word", () => {
    expect(pick(["Kokosmelk", "Melk"], "melk")).toEqual({ match: "Melk" });
    expect(pick(["Lettmelk 1 l", "Økologisk melk"], "melk")).toEqual({ match: "Økologisk melk" });
  });
  it("never guesses", () => {
    expect(pick(["Kokosmelk"], "melk")).toEqual({ match: null, like: ["Kokosmelk"] });
    expect(pick(["Vask bad", "Vask gulv"], "vask")).toEqual({ match: null, like: ["Vask bad", "Vask gulv"] });
    expect(pick(["Melk"], "egg")).toEqual({ match: null, like: [] });
  });
});

describe("what is still missing from the menu", () => {
  const line = (name: string, quantity: number | null, unit: string | null) => ({ name, quantity, unit });
  it("leaves out what is bought, and keeps the rest", () => {
    expect(withoutBought([line("Kjøttdeig", 500, "g"), line("Rømme", 3, "dl")], [line("kjøttdeig", 0.5, "kg")])).toEqual([line("Rømme", 3, "dl")]);
    expect(withoutBought([line("Kjøttdeig", 800, "g")], [line("Kjøttdeig", 500, "g")])).toEqual([line("Kjøttdeig", 300, "g")]);
  });
  it("counts amounts that can't be compared as bought", () => {
    expect(withoutBought([line("Gulrot", 400, "g")], [line("Gulrot", 1, "pk")])).toEqual([]);
    expect(withoutBought([line("Salt", null, null)], [line("Salt", null, null)])).toEqual([]);
  });
  it("uses what was bought only once", () => {
    expect(withoutBought([line("Løk", 2, "stk"), line("Løk", 2, "stk")], [line("Løk", 2, "stk")])).toEqual([line("Løk", 2, "stk")]);
  });
});

describe("next charge", () => {
  it("follows the original day through short months", () => {
    expect(upcomingCharge("2026-01-31", "month", "2026-02-10")).toBe("2026-02-28");
    expect(upcomingCharge("2026-01-31", "month", "2026-03-01")).toBe("2026-03-31");
    expect(upcomingCharge("2026-01-15", "month", "2026-01-15")).toBe("2026-01-15");
    expect(upcomingCharge("2024-02-29", "year", "2026-01-01")).toBe("2026-02-28");
    expect(upcomingCharge("2026-01-05", "week", "2026-01-13")).toBe("2026-01-19");
    expect(upcomingCharge(null, "month", "2026-01-01")).toBeNull();
  });
});

describe("small helpers", () => {
  it("adds up the same thing named twice", () => {
    expect(mergeItems(parseQuickInput("2 melk, egg og 1 melk")).map((i) => [i.name.toLowerCase(), i.quantity])).toEqual([
      ["melk", 3],
      ["egg", null],
    ]);
  });
  it("reads past the first thousand rows", async () => {
    const all = Array.from({ length: 2300 }, (_, i) => i);
    const page = (from: number, to: number) => Promise.resolve({ data: all.slice(from, to + 1) });
    expect(await allRows(page)).toHaveLength(2300);
    expect(await allRows(page, 1500)).toHaveLength(1500);
  });
  it("knows a question from a shopping list", () => {
    for (const q of ["hvor mye har vi brukt på mat", "Hva er til middag i morgen?", "mangler vi noe til tacoen", "når blir prisen lavere"]) expect(mayAsk(q)).toBe(true);
    for (const t of ["melk og brød", "bytt fredag til pizza", "minn meg på å ringe forsikringen torsdag"]) expect(mayAsk(t)).toBe(false);
  });
});
