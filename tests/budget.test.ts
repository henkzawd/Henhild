import { describe, expect, it } from "vitest";
import { builtInCategory, monthReports, transactionHashes } from "@/lib/budget/categories";

describe("budget categories", () => {
  it("recognises common Norwegian merchants", () => {
    expect(builtInCategory("Varekjøp REMA 1000 GRÜNERLØKKA", -312)).toBe("Dagligvarer");
    expect(builtInCategory("VISA 123456 WOLT OSLO", -289)).toBe("Spise ute og takeaway");
    expect(builtInCategory("Netflix.com", -149)).toBe("Abonnementer");
    expect(builtInCategory("Ruter AS", -40)).toBe("Transport");
    expect(builtInCategory("Overføring til sparekonto", -5000)).toBe("Overføringer");
    expect(builtInCategory("LØNN FRA OUS", 42000)).toBe("Inntekt");
    expect(builtInCategory("Kiwi retur", 50)).toBe("Dagligvarer");
    expect(builtInCategory("Ukjent firma AS", -100)).toBeNull();
  });

  it("sums a month and counts refunds against spending", () => {
    const [m] = monthReports(
      [
        { date: "2026-11-02", text: "REMA 1000", amount: -500 },
        { date: "2026-11-05", text: "REMA 1000", amount: 100 },
        { date: "2026-11-10", text: "Lønn", amount: 40000 },
        { date: "2026-11-12", text: "Overføring egen konto", amount: -10000 },
        { date: "2026-11-15", text: "Rart sted", amount: -200 },
      ],
      new Map([["rart sted", "Fritid og reise"]]),
    );
    expect(m).toMatchObject({ month: "2026-11", incomeFromBank: 40000, spent: 600 });
    expect(m.byCategory).toEqual({ Dagligvarer: 400, "Fritid og reise": 200 });
  });

  it("gives identical purchases on the same day different ids", () => {
    const t = { date: "2026-11-02", text: "Kiwi", amount: -20 };
    const [a, b] = transactionHashes([t, t]);
    expect(a).not.toBe(b);
    expect(transactionHashes([t])[0]).toBe(a);
  });
});

import { scaleLines } from "@/lib/shopping/quick-orders";
describe("faste bestillinger", () => {
  it("scales amounts and leaves the rest", () => {
    expect(scaleLines(["1 banan", "1 dl havregryn", "kanel"], 2)).toEqual(["2 Banan", "2 dl Havregryn", "kanel"]);
  });
});

import { minutesIn } from "@/app/(app)/mat/oppskrifter/[id]/cook-mode";
describe("tidtaker i matlaging", () => {
  it("finds the time in a step", () => {
    expect(minutesIn("Stek i 10–12 minutter til gylden")).toBe(12);
    expect(minutesIn("La det småkoke 1 time")).toBe(60);
    expect(minutesIn("Ha i 2 dl melk")).toBeNull();
    expect(minutesIn("Steikes i 25 min på 200 grader")).toBe(25);
  });
});
