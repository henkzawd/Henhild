import { describe, expect, it } from "vitest";
import { summarize } from "@/lib/bank/csv";
import { shopCandidates } from "@/lib/ai/shops";

const tx = (text: string, dates: string[], amount = -60) => dates.map((date) => ({ date, text, amount }));

describe("shopCandidates", () => {
  const merchants = summarize([
    ...tx("VISA Godt Brød Grünerløkka", ["2026-10-01", "2026-10-08", "2026-10-15", "2026-10-22"]),
    ...tx("REMA 1000 Sagene", ["2026-10-02", "2026-10-09", "2026-10-16"], -500),
    ...tx("Netflix", ["2026-09-01", "2026-10-01", "2026-11-01"], -129),
    ...tx("Tim Wendelboe", ["2026-10-01", "2026-11-01"], -250),
  ]);

  it("picks frequent special shops, not big grocery chains, subscriptions or rare visits", () => {
    expect(shopCandidates(merchants, new Set()).map((m) => m.example)).toEqual(["VISA Godt Brød Grünerløkka"]);
  });

  it("does not ask about a shop twice", () => {
    const key = shopCandidates(merchants, new Set())[0].merchant;
    expect(shopCandidates(merchants, new Set([key]))).toEqual([]);
  });
});
