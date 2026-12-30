import { describe, expect, it } from "vitest";
import { needsDayBefore, tidyNote, tradeDays } from "@/lib/menu/day-before";

const [MON, TUE, WED, THU, FRI, SAT] = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"];

describe("dishes that must be started the evening before", () => {
  it("knows them by tag or by how the steps begin", () => {
    expect(needsDayBefore({ tags: ["kylling", "planlegg dagen før"], steps: [] })).toBe(true);
    expect(needsDayBefore({ tags: [], steps: ["Dagen før: Salt kyllingen.", "Stek den."] })).toBe(true);
    expect(needsDayBefore({ tags: [], steps: ["Bland deigen. La den heve over natten i kjøleskapet."] })).toBe(true);
  });
  it("leaves out what only may be done the day before", () => {
    expect(needsDayBefore({ tags: ["fredag"], steps: ["La deigen heve i 1 time, eller over natten.", "Kan lages dagen før."] })).toBe(false);
    expect(needsDayBefore(null)).toBe(false);
  });
});

describe("notes that speak of other days", () => {
  const reminder = "Husk å legge kyllingen til lørdag i kjernemelk i kveld.";
  it("drops the reminder when Saturday's dish is swapped or removed", () => {
    expect(tidyNote(reminder, FRI, [SAT])).toBeNull();
    expect(tidyNote("Legg kyllingen i kjernemelk til i morgen.", FRI, [SAT])).toBeNull();
  });
  it("keeps it when some other day changes", () => {
    expect(tidyNote(reminder, FRI, [MON])).toBe(reminder);
  });
  it("doesn't take the reminder along when the dish it stood on moves", () => {
    expect(tidyNote(reminder, FRI, [FRI, WED], true)).toBeNull();
  });
  it("drops only the sentence that is wrong", () => {
    expect(tidyNote("Lag den mild. Resten spises torsdag.", TUE, [THU])).toBe("Lag den mild.");
  });
  it("isn't fooled by names of dishes, or by its own day", () => {
    expect(tidyNote("Fredagstaco med alt tilbehør.", FRI, [FRI, SAT], true)).toBe("Fredagstaco med alt tilbehør.");
    expect(tidyNote("Henrik på julebord fredag.", FRI, [FRI, SAT])).toBe("Henrik på julebord fredag.");
  });
});

describe("two dinners trading days", () => {
  const dinner = (date: string, note: string | null = null, adults = 2, children = 1) => ({ date, note, adults, children });
  it("takes the notes along with the dishes", () => {
    const res = tradeDays(dinner(MON, "Fet fisk denne uka."), dinner(WED));
    expect(res.a).toEqual({ date: WED, adults: 2, children: 1, note: "Fet fisk denne uka." });
    expect(res.b).toEqual({ date: MON, adults: 2, children: 1, note: null });
  });
  it("leaves who is home, and why, on the day", () => {
    const res = tradeDays(dinner(THU, "Henrik på julebord.", 1, 1), dinner(FRI, "Lag den mild."));
    expect(res.a).toEqual({ date: FRI, adults: 2, children: 1, note: null });
    expect(res.b).toEqual({ date: THU, adults: 1, children: 1, note: "Henrik på julebord. Lag den mild." });
  });
});
