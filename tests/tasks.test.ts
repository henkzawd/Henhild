import { describe, expect, it } from "vitest";
import { describeRecurrence, fromOsloParts, nextDue, osloParts } from "@/lib/tasks/recurrence";

const oslo = (s: string) => {
  const [d, t] = s.split(" ");
  const [year, month, day] = d.split("-").map(Number);
  const [hour, minute] = t.split(":").map(Number);
  return fromOsloParts({ year, month, day, hour, minute });
};
const show = (d: Date | null) => {
  if (!d) return null;
  const p = osloParts(d);
  const z = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${z(p.month)}-${z(p.day)} ${z(p.hour)}:${z(p.minute)}`;
};

describe("recurrence", () => {
  it("keeps Oslo time of day across daylight saving", () => {
    const next = nextDue({ recurrence: "weekly", recurrence_interval: 1, due_at: oslo("2026-03-23 18:00").toISOString() }, oslo("2026-03-23 19:00"));
    expect(show(next)).toBe("2026-03-30 18:00");
  });
  it("skips missed rounds for fixed schedules", () => {
    const next = nextDue({ recurrence: "weekly", recurrence_interval: 1, due_at: oslo("2026-01-05 09:00").toISOString() }, oslo("2026-01-21 12:00"));
    expect(show(next)).toBe("2026-01-26 09:00");
  });
  it("clamps month ends", () => {
    const next = nextDue({ recurrence: "monthly", recurrence_interval: 1, due_at: oslo("2026-01-31 08:00").toISOString() }, oslo("2026-01-31 09:00"));
    expect(show(next)).toBe("2026-02-28 08:00");
  });
  it("counts from when it was done for after_done", () => {
    const next = nextDue({ recurrence: "after_done", recurrence_interval: 42, due_at: oslo("2026-01-01 10:00").toISOString() }, oslo("2026-02-10 21:30"));
    expect(show(next)).toBe("2026-03-24 10:00");
  });
  it("returns null for one-off tasks", () => {
    expect(nextDue({ recurrence: "none", recurrence_interval: 1, due_at: null }, new Date())).toBeNull();
  });
  it("describes schedules in Norwegian", () => {
    expect(describeRecurrence("weekly", 1)).toBe("Hver uke");
    expect(describeRecurrence("monthly", 3)).toBe("Hver 3. måned");
    expect(describeRecurrence("after_done", 42)).toBe("6 uker etter sist");
  });
});

import { snoozeUntil } from "@/lib/tasks/snooze";

describe("snooze", () => {
  it("picks sensible times", () => {
    const now = oslo("2026-05-12 14:10");
    expect(show(snoozeUntil("1h", now))).toBe("2026-05-12 15:10");
    expect(show(snoozeUntil("kveld", now))).toBe("2026-05-12 19:00");
    expect(show(snoozeUntil("morgen", now))).toBe("2026-05-13 08:00");
    expect(show(snoozeUntil("uke", now))).toBe("2026-05-19 08:00");
    expect(show(snoozeUntil("kveld", oslo("2026-05-12 20:00")))).toBe("2026-05-12 21:00");
  });
});

import { bucketOf, describeDue } from "@/lib/tasks/group";

describe("grouping", () => {
  it("buckets by Oslo date", () => {
    const today = "2026-05-12";
    expect(bucketOf(oslo("2026-05-11 23:30").toISOString(), today)).toBe("overdue");
    expect(bucketOf(oslo("2026-05-12 00:30").toISOString(), today)).toBe("today");
    expect(bucketOf(oslo("2026-05-19 10:00").toISOString(), today)).toBe("week");
    expect(bucketOf(oslo("2026-05-20 10:00").toISOString(), today)).toBe("later");
    expect(bucketOf(null, today)).toBe("nodate");
    expect(describeDue(oslo("2026-05-13 08:00").toISOString(), today)).toBe("i morgen 08:00");
  });
});
