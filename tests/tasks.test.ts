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
  it("goes back to the 31st after a shorter month", () => {
    const task = { recurrence: "monthly" as const, recurrence_interval: 1, month_day: 31 };
    expect(show(nextDue({ ...task, due_at: oslo("2026-02-28 08:00").toISOString() }, oslo("2026-02-28 09:00")))).toBe("2026-03-31 08:00");
    // Two rounds late, through a short month.
    expect(show(nextDue({ ...task, due_at: oslo("2026-01-31 08:00").toISOString() }, oslo("2026-03-05 09:00")))).toBe("2026-03-31 08:00");
    // Moved to another day since: that day counts.
    expect(show(nextDue({ ...task, due_at: oslo("2026-02-15 08:00").toISOString() }, oslo("2026-02-15 09:00")))).toBe("2026-03-15 08:00");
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

import type { SupabaseClient } from "@supabase/supabase-js";
import { completeTask, type TaskRow } from "@/lib/tasks/core";

describe("completing", () => {
  /** One task row, updated only when every filter still matches, like the database does. */
  const db = (row: Record<string, unknown>, fail = false) => {
    const log: unknown[] = [];
    const client = {
      from: (table: string) => {
        if (table === "task_completions") return { insert: (v: unknown) => (log.push(v), Promise.resolve({ error: null })) };
        const filters: [string, unknown][] = [];
        let change: Record<string, unknown> = {};
        const q = {
          update: (v: Record<string, unknown>) => ((change = v), q),
          eq: (k: string, v: unknown) => (filters.push([k, v]), q),
          is: (k: string, v: unknown) => (filters.push([k, v]), q),
          select: () => {
            if (fail) return Promise.resolve({ data: null, error: { message: "nede" } });
            const hit = filters.every(([k, v]) => (row[k] ?? null) === v);
            if (hit) Object.assign(row, change);
            return Promise.resolve({ data: hit ? [{ id: row.id }] : [], error: null });
          },
        };
        return q;
      },
    } as unknown as SupabaseClient;
    return { client, log };
  };
  const task = { id: "t", household_id: "h", recurrence: "weekly", recurrence_interval: 1, month_day: null, due_at: oslo("2026-03-02 18:00").toISOString(), completed_at: null, rotate: false, assignee_id: null, checklist: [] } as unknown as TaskRow;
  const now = oslo("2026-03-02 19:00");

  it("does one round only, also when both tap", async () => {
    const row = { ...task } as unknown as Record<string, unknown>;
    const { client, log } = db(row);
    expect(await Promise.all([completeTask(client, task, "u1", now), completeTask(client, task, "u2", now)])).toEqual(["done", "already"]);
    expect(show(new Date(row.due_at as string))).toBe("2026-03-09 18:00");
    expect(log).toHaveLength(1);
  });
  it("says so when it couldn't be saved", async () => {
    const { client, log } = db({ ...task } as unknown as Record<string, unknown>, true);
    expect(await completeTask(client, task, "u1", now)).toBe("failed");
    expect(log).toHaveLength(0);
  });
});

import { actionToken, checkActionToken, isTemporaryPushError } from "@/lib/push/server";

describe("notification buttons", () => {
  it("only work for the round they were sent for", () => {
    const token = actionToken("s", "t", "2026-03-02T17:00:00+00:00");
    expect(checkActionToken("s", "t", "2026-03-02T17:00:00.000Z", token)).toBe("ok");
    expect(checkActionToken("s", "t", "2026-03-09T17:00:00Z", token)).toBe("old");
    expect(checkActionToken("s", "other", "2026-03-02T17:00:00Z", token)).toBe("invalid");
    expect(checkActionToken("s", "t", "2026-03-09T17:00:00Z", token.replace(/^\d+/, "1"))).toBe("invalid");
    expect(checkActionToken("s", "t", null, "tull")).toBe("invalid");
  });
  it("knows which push errors are worth another try", () => {
    expect([undefined, 429, 503].map(isTemporaryPushError)).toEqual([true, true, true]);
    expect([400, 403, 413].map(isTemporaryPushError)).toEqual([false, false, false]);
  });
});
