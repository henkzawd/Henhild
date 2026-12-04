import { describe, expect, it } from "vitest";
import { checkDailyBecauseNeeded, describeLeft, neededReminder } from "@/lib/wishes/needed";

describe("Trengs innen", () => {
  it("reminds a month before, a week before and on the day, once each", () => {
    expect(neededReminder("2026-12-31", null, "2026-11-20")).toBeNull();
    expect(neededReminder("2026-12-31", null, "2026-12-01")).toBe("30");
    expect(neededReminder("2026-12-31", "30", "2026-12-10")).toBeNull();
    expect(neededReminder("2026-12-31", "30", "2026-12-24")).toBe("7");
    expect(neededReminder("2026-12-31", "7", "2026-12-31")).toBe("0");
    expect(neededReminder("2026-12-31", "0", "2026-12-31")).toBeNull();
  });
  it("catches up when added close to the date, and stops after it", () => {
    expect(neededReminder("2026-12-05", null, "2026-12-01")).toBe("7");
    expect(neededReminder("2026-12-01", null, "2026-12-05")).toBeNull();
    expect(neededReminder(null, null, "2026-12-05")).toBeNull();
  });
  it("checks prices daily in the last month", () => {
    expect(checkDailyBecauseNeeded("2026-12-31", "2026-12-15")).toBe(true);
    expect(checkDailyBecauseNeeded("2027-03-01", "2026-12-15")).toBe(false);
    expect(checkDailyBecauseNeeded(null, "2026-12-15")).toBe(false);
  });
  it("describes the time left", () => {
    expect(describeLeft(0)).toBe("i dag");
    expect(describeLeft(1)).toBe("i morgen");
    expect(describeLeft(5)).toBe("om 5 dager");
    expect(describeLeft(21)).toBe("om 3 uker");
  });
});
