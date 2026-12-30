import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "@/lib/dates";
import { allRows } from "@/lib/supabase/all-rows";

/**
 * "Angre" for the quick-add box: before it changes anything, we look at everything it can touch (open shopping
 * items, dinners the next weeks, open tasks, wishes, fast orders and the app's own calendar changes). Afterwards
 * only the difference is kept, and undo reverts exactly that. What the other phone has done since, stays.
 */
type Row = Record<string, unknown>;
type Snapshot = { today: string; tables: Record<string, Row[]> };
type Change = { added: string[]; removed: Row[]; changed: { id: string; before: Row; after: Row }[] };
type Saved = { version: 2; tables: Record<string, Change> };

type Scope = { table: string; filter: (q: Query, s: { householdId: string; today: string }) => Query };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Query = any;

const SCOPES: Scope[] = [
  { table: "shopping_items", filter: (q) => q.eq("checked", false) },
  { table: "meal_plan_entries", filter: (q, s) => q.gte("date", addDays(s.today, -1)).lte("date", addDays(s.today, 21)) },
  // After the dinners, so a dinner that comes back is there before what stood beside it.
  { table: "meal_plan_sides", filter: (q, s) => q.gte("created_at", addDays(s.today, -60)) },
  { table: "tasks", filter: (q) => q.is("completed_at", null) },
  { table: "wishes", filter: (q) => q.eq("status", "active") },
  { table: "quick_orders", filter: (q) => q },
  { table: "calendar_hidden_events", filter: (q, s) => q.gte("date", addDays(s.today, -1)) },
  { table: "calendar_local_events", filter: (q, s) => q.gte("date", addDays(s.today, -1)) },
];

async function read(admin: SupabaseClient, householdId: string, today: string): Promise<Record<string, Row[]>> {
  const results = await Promise.all(
    SCOPES.map(async (scope) => {
      const rows = await allRows<Row>(async (from, to) => {
        const res = await scope.filter(admin.from(scope.table).select("*").eq("household_id", householdId), { householdId, today }).order("id").range(from, to);
        // Never guess here: a failed read would look like everything was new.
        if (res.error) throw new Error(`Kunne ikke lese ${scope.table}`);
        return res;
      });
      return [scope.table, rows] as const;
    }),
  );
  return Object.fromEntries(results);
}

const byId = async (admin: SupabaseClient, table: string, householdId: string, ids: string[]) => {
  if (!ids.length) return new Map<string, Row>();
  const { data, error } = await admin.from(table).select("*").eq("household_id", householdId).in("id", ids);
  if (error) throw new Error(`Kunne ikke lese ${table}`);
  return new Map((data as Row[]).map((r) => [r.id as string, r]));
};

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Kept by the database itself.
const OWN = new Set(["id", "updated_at"]);

/** What differs between two looks at a table, leaving out what someone else added meanwhile. */
export function difference(before: Row[], now: Row[], userId: string): Change {
  const old = new Map(before.map((r) => [r.id as string, r]));
  const current = new Set(now.map((r) => r.id as string));
  const change: Change = { added: [], removed: before.filter((r) => !current.has(r.id as string)), changed: [] };
  for (const row of now) {
    const was = old.get(row.id as string);
    if (!was) {
      if (!row.created_by || row.created_by === userId) change.added.push(row.id as string);
      continue;
    }
    const fields = Object.keys(row).filter((k) => !OWN.has(k) && !same(row[k], was[k]));
    if (fields.length) {
      const pick = (r: Row) => Object.fromEntries(fields.map((k) => [k, r[k] ?? null]));
      change.changed.push({ id: row.id as string, before: pick(was), after: pick(row) });
    }
  }
  return change;
}

export async function takeSnapshot(admin: SupabaseClient, householdId: string, today: string): Promise<Snapshot> {
  return { today, tables: await read(admin, householdId, today) };
}

/** Saves what changed since the snapshot so it can be undone. Returns its id, or null when there is nothing to undo. */
export async function saveUndo(admin: SupabaseClient, ctx: { householdId: string; userId: string }, snapshot: Snapshot, summary: string) {
  try {
    const now = await read(admin, ctx.householdId, snapshot.today);
    const tables: Saved["tables"] = {};
    for (const { table } of SCOPES) {
      const change = difference(snapshot.tables[table] ?? [], now[table], ctx.userId);
      // Ticked off or done on the other phone in the meantime isn't removed.
      const still = await byId(admin, table, ctx.householdId, change.removed.map((r) => r.id as string));
      change.removed = change.removed.filter((r) => !still.has(r.id as string));
      if (change.added.length || change.removed.length || change.changed.length) tables[table] = change;
    }
    if (!Object.keys(tables).length) return null;
    const saved: Saved = { version: 2, tables };
    // Keep only the last day's copies.
    await admin.from("quick_undo").delete().eq("household_id", ctx.householdId).lt("created_at", new Date(Date.now() - 86_400_000).toISOString());
    const { data } = await admin
      .from("quick_undo")
      .insert({ household_id: ctx.householdId, user_id: ctx.userId, snapshot: saved, summary: summary.slice(0, 500) })
      .select("id")
      .single();
    return (data?.id as string | undefined) ?? null;
  } catch (err) {
    console.error("Could not save undo", err);
    return null; // The change itself is done; there is just no "Angre" for it.
  }
}

export const UNDO_MINUTES = 30;

/** Bought or done since: no longer something to take away. */
const isFinished = (r: Row) => r.checked === true || !!r.completed_at || r.status === "bought";

async function revert(admin: SupabaseClient, householdId: string, table: string, change: Change) {
  const now = await byId(admin, table, householdId, [...change.added, ...change.removed.map((r) => r.id as string), ...change.changed.map((c) => c.id)]);
  const check = ({ error }: { error: unknown }) => {
    if (error) throw new Error(`Kunne ikke angre i ${table}`);
  };
  const added = change.added.map((id) => now.get(id)).filter((r): r is Row => !!r);
  const drop = added.filter((r) => !isFinished(r)).map((r) => r.id as string);
  if (drop.length) check(await admin.from(table).delete().eq("household_id", householdId).in("id", drop));
  // The new line was bought before the undo: the old line for the same thing isn't needed any more.
  const bought = new Set(added.filter(isFinished).map((r) => String(r.name ?? r.title ?? r.id).toLowerCase()));
  const back = change.removed.filter((r) => !now.has(r.id as string) && !bought.has(String(r.name ?? r.title ?? r.id).toLowerCase()));
  if (back.length) {
    check(
      await admin.from(table).insert(
        back.map((r) => {
          const row = { ...r };
          delete row.updated_at;
          return row;
        }),
      ),
    );
  }
  for (const c of change.changed) {
    const row = now.get(c.id);
    if (!row) continue;
    // Only what still is as the box left it; a field someone has changed since is theirs.
    const fields = Object.keys(c.before).filter((k) => same(row[k], c.after[k]));
    if (fields.length) check(await admin.from(table).update(Object.fromEntries(fields.map((k) => [k, c.before[k]]))).eq("household_id", householdId).eq("id", c.id));
  }
}

/** Takes back what the box did, and nothing else. */
export async function undoQuick(admin: SupabaseClient, ctx: { householdId: string; userId: string }, id: string) {
  const { data } = await admin
    .from("quick_undo")
    .select("snapshot, used_at, created_at, user_id")
    .eq("id", id)
    .eq("household_id", ctx.householdId)
    .maybeSingle();
  if (!data || data.user_id !== ctx.userId) return { ok: false as const, error: "Fant ikke det som skulle angres." };
  if (data.used_at) return { ok: false as const, error: "Dette er allerede angret." };
  if (Date.now() - Date.parse(data.created_at as string) > UNDO_MINUTES * 60_000) {
    return { ok: false as const, error: `Det går bare an å angre de første ${UNDO_MINUTES} minuttene.` };
  }
  const saved = data.snapshot as Saved;
  if (saved.version !== 2) return { ok: false as const, error: "Dette kan ikke angres lenger." };
  try {
    for (const scope of SCOPES) {
      const change = saved.tables[scope.table];
      if (change) await revert(admin, ctx.householdId, scope.table, change);
    }
  } catch (err) {
    console.error("Undo failed", err);
    return { ok: false as const, error: "Fikk ikke angret alt. Prøv igjen." };
  }
  await admin.from("quick_undo").update({ used_at: new Date().toISOString() }).eq("id", id);
  return { ok: true as const };
}
