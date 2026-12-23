import { describe, expect, it } from "vitest";
import { applyOp, cacheItems, finish, isOldNews, loadCachedItems, loadQueue, outcomeOf, saveQueue, type QueuedOp } from "@/lib/shopping/offline";

describe("changes made on the phone", () => {
  it("are kept until they are saved, unless the server really says no", () => {
    expect(outcomeOf(201, false)).toBe("saved");
    for (const status of [0, 408, 429, 500, 503]) expect(outcomeOf(status, true)).toBe("retry");
    expect(outcomeOf(401, true)).toBe("login");
    for (const status of [400, 403, 404, 409]) expect(outcomeOf(status, true)).toBe("refused");
  });

  it("survive without storage, and only the one that is dealt with goes", () => {
    // No localStorage here, like a phone with full or blocked storage.
    const a: QueuedOp = { kind: "update", id: "1", patch: { checked: true } };
    const b: QueuedOp = { kind: "delete", ids: ["2"] };
    saveQueue([a, b]);
    finish({ kind: "delete", ids: ["3"] });
    expect(loadQueue()).toEqual([a, b]);
    finish(a);
    expect(loadQueue()).toEqual([b]);
    finish(b);
    expect(loadQueue()).toEqual([]);
    cacheItems("l", [{ id: "1" }], 5);
    expect(loadCachedItems("l")).toEqual({ savedAt: 5, items: [{ id: "1" }] });
    expect(loadCachedItems("other")).toBeNull();
  });

  it("aren't undone by an echo of an earlier tap", () => {
    expect(isOldNews("2026-01-01T10:00:01+00:00", "2026-01-01T10:00:02+00:00")).toBe(true);
    expect(isOldNews("2026-01-01T10:00:03+00:00", "2026-01-01T10:00:02+00:00")).toBe(false);
    expect(isOldNews("2026-01-01T10:00:03+00:00", undefined)).toBe(false);
    // Two taps on plus: news about the first arrives while the second waits.
    const waiting: QueuedOp[] = [{ kind: "update", id: "1", patch: { quantity: 3 } }];
    expect(waiting.reduce(applyOp, [{ id: "1", quantity: 2 }])).toEqual([{ id: "1", quantity: 3 }]);
  });
});
