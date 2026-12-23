import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saveUndo, takeSnapshot, undoQuick } from "@/lib/quick/undo";

type Row = Record<string, unknown>;

/** Just enough of the Supabase client for the undo code, backed by plain arrays. */
function fakeDb(tables: Record<string, Row[]>) {
  let seq = 0;
  const from = (table: string) => {
    tables[table] ??= [];
    const filters: ((r: Row) => boolean)[] = [];
    let op: { kind: "select" | "delete" | "update" | "insert"; values?: Row | Row[] } = { kind: "select" };
    const rows = () => tables[table].filter((r) => filters.every((f) => f(r)));
    const run = () => {
      if (op.kind === "delete") {
        const gone = new Set(rows());
        tables[table] = tables[table].filter((r) => !gone.has(r));
        return { data: null, error: null };
      }
      if (op.kind === "update") {
        rows().forEach((r) => Object.assign(r, op.values));
        return { data: null, error: null };
      }
      if (op.kind === "insert") {
        const added = [op.values!].flat().map((v) => ({ id: `new-${++seq}`, created_at: new Date().toISOString(), ...v }));
        tables[table].push(...added);
        return { data: added, error: null };
      }
      return { data: rows().map((r) => ({ ...r })), error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
      gte: (k: string, v: string) => (filters.push((r) => String(r[k]) >= v), q),
      lte: (k: string, v: string) => (filters.push((r) => String(r[k]) <= v), q),
      lt: (k: string, v: string) => (filters.push((r) => String(r[k]) < v), q),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), q),
      order: () => q,
      range: () => q,
      delete: () => ((op = { kind: "delete" }), q),
      update: (v: Row) => ((op = { kind: "update", values: v }), q),
      insert: (v: Row | Row[]) => ((op = { kind: "insert", values: v }), q),
      single: () => Promise.resolve({ data: (run().data as Row[])[0] ?? null, error: null }),
      maybeSingle: () => Promise.resolve({ data: (run().data as Row[] | null)?.[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, fail),
    };
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

describe("angre", () => {
  it("puts removed things back and takes added things away", async () => {
    const h = "hh";
    const db = {
      shopping_items: [
        { id: "melk", household_id: h, name: "Melk", quantity: 1, checked: false },
        { id: "egg", household_id: h, name: "Egg", quantity: 12, checked: false },
        { id: "gammel", household_id: h, name: "Brød", checked: true },
      ],
      meal_plan_entries: [{ id: "taco", household_id: h, date: "2026-12-11", title: "Taco" }],
      tasks: [],
      wishes: [],
      quick_orders: [],
      calendar_hidden_events: [],
      calendar_local_events: [],
      quick_undo: [],
    } as Record<string, Row[]>;
    const admin = fakeDb(db);
    const ctx = { householdId: h, userId: "u1" };

    const snap = await takeSnapshot(admin, h, "2026-12-04");
    // What the box did: removed milk and the taco, changed eggs, added oat milk.
    db.shopping_items = db.shopping_items.filter((r) => r.id !== "melk");
    db.shopping_items.find((r) => r.id === "egg")!.quantity = 24;
    db.shopping_items.push({ id: "havre", household_id: h, name: "Havremelk", checked: false });
    db.meal_plan_entries = [];
    const id = await saveUndo(admin, ctx, snap, "test");

    expect(await undoQuick(admin, ctx, id!)).toEqual({ ok: true });
    expect(db.shopping_items.map((r) => r.id).sort()).toEqual(["egg", "gammel", "melk"]);
    expect(db.shopping_items.find((r) => r.id === "egg")!.quantity).toBe(12);
    expect(db.meal_plan_entries.map((r) => r.id)).toEqual(["taco"]);
    // Only once, and only for the one who did it.
    expect((await undoQuick(admin, ctx, id!)).ok).toBe(false);
  });

  it("leaves what the other one has done since", async () => {
    const h = "hh";
    const db = {
      shopping_items: [
        { id: "egg", household_id: h, name: "Egg", quantity: 12, note: null, checked: false },
        { id: "melk", household_id: h, name: "Melk", quantity: 1, note: null, checked: false },
      ],
      tasks: [{ id: "søppel", household_id: h, title: "Søppel", due_at: "a", assignee_id: "u1", completed_at: null }],
      quick_undo: [],
    } as Record<string, Row[]>;
    const admin = fakeDb(db);
    const ctx = { householdId: h, userId: "u1" };
    const item = (id: string) => db.shopping_items.find((r) => r.id === id);

    const snap = await takeSnapshot(admin, h, "2026-12-04");
    // The box: more eggs, oat milk and rice, and moved a task. Meanwhile the other one added bread and bought the milk.
    item("egg")!.quantity = 24;
    db.shopping_items.push({ id: "havre", household_id: h, name: "Havremelk", checked: false, created_by: "u1" });
    db.shopping_items.push({ id: "ris", household_id: h, name: "Ris", checked: false, created_by: "u1" });
    db.shopping_items.push({ id: "brød", household_id: h, name: "Brød", checked: false, created_by: "u2" });
    item("melk")!.checked = true;
    db.tasks[0].due_at = "b";
    const id = await saveUndo(admin, ctx, snap, "test");
    // After it: the other one wrote a note on the eggs, bought the rice, moved the task again and added butter.
    item("egg")!.note = "økologisk";
    item("ris")!.checked = true;
    db.tasks[0].due_at = "c";
    db.shopping_items.push({ id: "smør", household_id: h, name: "Smør", checked: false, created_by: "u2" });

    expect(await undoQuick(admin, ctx, id!)).toEqual({ ok: true });
    expect(db.shopping_items.map((r) => r.id).sort()).toEqual(["brød", "egg", "melk", "ris", "smør"]);
    expect(item("egg")).toMatchObject({ quantity: 12, note: "økologisk" });
    expect(item("melk")!.checked).toBe(true);
    expect(db.tasks[0].due_at).toBe("c");
  });

  it("never treats a failed read as something to remove", async () => {
    const admin = { from: () => ({ select: () => ({ eq: () => failing }) }) } as unknown as SupabaseClient;
    const failing: Record<string, unknown> = {};
    for (const m of ["eq", "is", "gte", "lte", "order"]) failing[m] = () => failing;
    failing.range = () => Promise.resolve({ data: null, error: { message: "nede" } });
    await expect(takeSnapshot(admin, "hh", "2026-12-04")).rejects.toThrow();
    expect(await saveUndo(admin, { householdId: "hh", userId: "u1" }, { today: "2026-12-04", tables: {} }, "test")).toBeNull();
  });
});
