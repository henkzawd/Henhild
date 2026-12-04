import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "@/lib/dates";

/**
 * "Angre" for the quick-add box: before it changes anything, we keep a copy of everything it can touch
 * (open shopping items, dinners the next weeks, open tasks, wishes, fast orders and the app's own calendar
 * changes). Undo puts those rows back and removes rows that were added since.
 */
type Snapshot = {
  today: string;
  tables: Record<string, Record<string, unknown>[]>;
};

type Scope = { table: string; filter: (q: Query, s: { householdId: string; today: string }) => Query };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Query = any;

const SCOPES: Scope[] = [
  { table: "shopping_items", filter: (q) => q.eq("checked", false) },
  { table: "meal_plan_entries", filter: (q, s) => q.gte("date", addDays(s.today, -1)).lte("date", addDays(s.today, 21)) },
  { table: "tasks", filter: (q) => q.is("completed_at", null) },
  { table: "wishes", filter: (q) => q.eq("status", "active") },
  { table: "quick_orders", filter: (q) => q },
  { table: "calendar_hidden_events", filter: (q, s) => q.gte("date", addDays(s.today, -1)) },
  { table: "calendar_local_events", filter: (q, s) => q.gte("date", addDays(s.today, -1)) },
];

async function read(admin: SupabaseClient, householdId: string, today: string) {
  const results = await Promise.all(
    SCOPES.map(async (scope) => {
      const { data } = await scope.filter(admin.from(scope.table).select("*").eq("household_id", householdId), { householdId, today }).limit(1000);
      return [scope.table, (data ?? []) as Record<string, unknown>[]] as const;
    }),
  );
  return Object.fromEntries(results);
}

export async function takeSnapshot(admin: SupabaseClient, householdId: string, today: string): Promise<Snapshot> {
  return { today, tables: await read(admin, householdId, today) };
}

/** Saves the copy so it can be undone. Returns its id. */
export async function saveUndo(admin: SupabaseClient, ctx: { householdId: string; userId: string }, snapshot: Snapshot, summary: string) {
  // Keep only the last day's copies.
  await admin.from("quick_undo").delete().eq("household_id", ctx.householdId).lt("created_at", new Date(Date.now() - 86_400_000).toISOString());
  const { data } = await admin
    .from("quick_undo")
    .insert({ household_id: ctx.householdId, user_id: ctx.userId, snapshot, summary: summary.slice(0, 500) })
    .select("id")
    .single();
  return (data?.id as string | undefined) ?? null;
}

export const UNDO_MINUTES = 30;

/** Puts everything back as it was. Changes made by others in between to the same things are overwritten. */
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
  const snapshot = data.snapshot as Snapshot;
  const now = await read(admin, ctx.householdId, snapshot.today);
  for (const scope of SCOPES) {
    const before = snapshot.tables[scope.table] ?? [];
    const beforeIds = new Set(before.map((r) => r.id as string));
    const added = (now[scope.table] ?? []).map((r) => r.id as string).filter((rid) => !beforeIds.has(rid));
    if (added.length) await admin.from(scope.table).delete().eq("household_id", ctx.householdId).in("id", added);
    if (before.length) {
      // Drop timestamps that the database keeps itself.
      const rows = before.map(({ updated_at: _u, ...rest }) => rest);
      await admin.from(scope.table).upsert(rows, { onConflict: "id" });
    }
  }
  await admin.from("quick_undo").update({ used_at: new Date().toISOString() }).eq("id", id);
  return { ok: true as const };
}
