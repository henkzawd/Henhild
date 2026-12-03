import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fromOsloParts, osloParts } from "@/lib/tasks/recurrence";
import { AI_MODEL, hasAnthropicKey, MODEL_PRICES, NOK_PER_USD, PRICES } from "./config";

export class AiUnavailable extends Error {}

type Usage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number } | null;
};

export function costNok(usage: Usage, model = AI_MODEL) {
  // Unknown (newer) models are counted at the higher price, to stay on the safe side of the budget.
  const p = MODEL_PRICES[model.replace(/-\d{8}$/, "")] ?? MODEL_PRICES[AI_MODEL];
  const usd =
    (usage.input_tokens * p.input +
      usage.output_tokens * p.output +
      (usage.cache_read_input_tokens ?? 0) * p.cacheRead +
      (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite) /
      1_000_000 +
    (usage.server_tool_use?.web_search_requests ?? 0) * PRICES.perWebSearch;
  return usd * NOK_PER_USD;
}

/** This month's spend (Oslo month) and the budget. */
export async function aiBudget(admin: SupabaseClient, householdId: string) {
  const p = osloParts(new Date());
  const monthStart = fromOsloParts({ year: p.year, month: p.month, day: 1, hour: 0, minute: 0 }).toISOString();
  const [{ data: settings }, { data: rows }] = await Promise.all([
    admin.from("household_settings").select("ai_budget_nok").eq("household_id", householdId).maybeSingle(),
    admin.from("ai_usage").select("cost_nok").eq("household_id", householdId).gte("created_at", monthStart),
  ]);
  const spent = (rows ?? []).reduce((sum, r) => sum + Number(r.cost_nok), 0);
  const budget = settings?.ai_budget_nok ?? 100;
  return { spent, budget, left: budget - spent };
}

/**
 * Gives a Claude client after checking the key and the monthly budget, and a function that
 * records what a response cost. Every call in the app goes through here.
 */
export async function aiSession(
  admin: SupabaseClient,
  ctx: { householdId: string; userId: string | null; feature: string },
) {
  if (!hasAnthropicKey()) throw new AiUnavailable("Claude er ikke koblet til appen ennå.");
  const { left, budget } = await aiBudget(admin, ctx.householdId);
  if (left <= 0) {
    throw new AiUnavailable(`Månedens grense for Claude (${budget} kr) er nådd. Den kan endres under Innstillinger.`);
  }
  const client = new Anthropic();
  async function record(usage: Usage, model = AI_MODEL) {
    await admin.from("ai_usage").insert({
      household_id: ctx.householdId,
      user_id: ctx.userId,
      feature: ctx.feature,
      model,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      cache_read_tokens: usage.cache_read_input_tokens ?? 0,
      cache_write_tokens: usage.cache_creation_input_tokens ?? 0,
      web_searches: usage.server_tool_use?.web_search_requests ?? 0,
      cost_nok: costNok(usage, model),
    });
  }
  return { client, record };
}
