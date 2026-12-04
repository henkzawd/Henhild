import { describe, expect, it } from "vitest";
import { describeInterval, regularItems, runningLow, snoozeDays, type Staple } from "@/lib/shopping/running-low";

const buys = (name: string, days: string[], source: string | null = "app") => days.map((day) => ({ name, day, source }));
const staple = (s: Partial<Staple> & { name: string }): Staple => ({
  id: s.name,
  buy_where: "liste",
  store: null,
  merchant_key: null,
  interval_days: null,
  snoozed_until: null,
  muted: false,
  ...s,
});

describe("runningLow", () => {
  it("finds an item bought at a steady rhythm once most of the gap has passed", () => {
    const purchases = buys("Kaffe", ["2026-11-01", "2026-11-11", "2026-11-21"]);
    expect(runningLow({ purchases, staples: [], onList: [], today: "2026-11-28" })).toEqual([]);
    const due = runningLow({ purchases, staples: [], onList: [], today: "2026-11-30" });
    expect(due.map((i) => [i.name, i.intervalDays, i.daysSince])).toEqual([["Kaffe", 10, 9]]);
  });

  it("needs three separate days before guessing, and counts one day once", () => {
    const purchases = buys("Bleier", ["2026-11-01", "2026-11-01", "2026-11-15"]);
    expect(regularItems({ purchases, staples: [], onList: [], today: "2026-12-01" })).toEqual([]);
  });

  it("ignores dinner ingredients from the menu, but not when the family marked them as regular", () => {
    const purchases = buys("Kjøttdeig", ["2026-11-01", "2026-11-08", "2026-11-15"], "menu");
    expect(regularItems({ purchases, staples: [], onList: [], today: "2026-11-22" })).toEqual([]);
    expect(regularItems({ purchases, staples: [staple({ name: "kjøttdeig" })], onList: [], today: "2026-11-22" })).toHaveLength(1);
  });

  it("skips what is already on the list, snoozed or muted", () => {
    const purchases = buys("Melk", ["2026-11-01", "2026-11-05", "2026-11-09"]);
    const base = { purchases, today: "2026-11-20" };
    expect(runningLow({ ...base, staples: [], onList: ["melk"] })).toEqual([]);
    expect(runningLow({ ...base, staples: [staple({ name: "Melk", snoozed_until: "2026-11-22" })], onList: [] })).toEqual([]);
    expect(runningLow({ ...base, staples: [staple({ name: "Melk", muted: true })], onList: [] })).toEqual([]);
    expect(runningLow({ ...base, staples: [staple({ name: "Melk", snoozed_until: "2026-11-20" })], onList: [] })).toHaveLength(1);
  });

  it("forgets things they seem to have stopped buying", () => {
    const purchases = buys("Smoothiemix", ["2026-06-01", "2026-06-05", "2026-06-09"]);
    expect(regularItems({ purchases, staples: [], onList: [], today: "2026-11-01" })).toEqual([]);
  });

  it("uses their own interval, and bank visits to the shop they named", () => {
    const bread = staple({ name: "Brød", buy_where: "butikk", store: "Godt Brød", merchant_key: "godt brød", interval_days: 4 });
    const due = runningLow({
      purchases: [],
      bankVisits: [
        { merchantKey: "godt brød", day: "2026-11-20" },
        { merchantKey: "annet", day: "2026-11-25" },
      ],
      staples: [bread],
      onList: [],
      today: "2026-11-24",
    });
    expect(due.map((i) => [i.name, i.buyWhere, i.store, i.daysSince])).toEqual([["Brød", "butikk", "Godt Brød", 4]]);
  });
});

describe("helpers", () => {
  it("describes intervals in plain Norwegian", () => {
    expect(describeInterval(7)).toBe("hver uke");
    expect(describeInterval(14)).toBe("annenhver uke");
    expect(describeInterval(21)).toBe("hver 3. uke");
    expect(describeInterval(9)).toBe("hver 9. dag");
    expect(describeInterval(30)).toBe("hver måned");
  });
  it("snoozes for about a third of the gap", () => {
    expect(snoozeDays(3)).toBe(2);
    expect(snoozeDays(12)).toBe(4);
    expect(snoozeDays(90)).toBe(14);
  });
});
