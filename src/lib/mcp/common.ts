import type { SupabaseClient } from "@supabase/supabase-js";
import { fromOsloParts } from "@/lib/tasks/recurrence";

export type McpContext = { admin: SupabaseClient; householdId: string; userId: string };

export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: McpContext, args: Record<string, unknown>) => Promise<unknown>;
};

export const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
export const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
export const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** An error whose message is shown to Claude as it is. */
export class ToolError extends Error {}

/** "2026-12-24 18:00" or "2026-12-24" in Oslo time, or a full ISO timestamp. */
export function parseWhen(value: string | null): string | null {
  if (!value) return null;
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/);
  if (m) {
    return fromOsloParts({ year: +m[1], month: +m[2], day: +m[3], hour: m[4] ? +m[4] : 18, minute: m[5] ? +m[5] : 0 }).toISOString();
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new ToolError(`Forstår ikke tidspunktet «${value}». Bruk ÅÅÅÅ-MM-DD TT:MM.`);
  return d.toISOString();
}

export async function log(ctx: McpContext, action: string, entity: string, entityId: string | null, details: Record<string, unknown> = {}) {
  await ctx.admin.from("activity_log").insert({
    household_id: ctx.householdId,
    user_id: ctx.userId,
    source: "claude",
    action,
    entity,
    entity_id: entityId,
    details,
  });
}
