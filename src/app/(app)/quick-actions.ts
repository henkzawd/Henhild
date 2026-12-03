"use server";

import { revalidatePath } from "next/cache";
import Anthropic from "@anthropic-ai/sdk";
import { requireProfile } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasAnthropicKey } from "@/lib/ai/config";
import { AiUnavailable } from "@/lib/ai/run";
import { quickAdd } from "@/lib/ai/quick";
import { callTool } from "@/lib/mcp/tools";

export type QuickResult = { ok: true; message: string } | { ok: false; error: string };

/** The "+" box on I dag: shopping items, tasks and wishes from one sentence. */
export async function quickAddAnything(text: string): Promise<QuickResult> {
  const profile = await requireProfile();
  const input = text.trim().slice(0, 1000);
  if (!input) return { ok: false, error: "Skriv noe først." };
  const admin = createAdminClient();
  const ctx = { householdId: profile.household_id, userId: profile.id, firstName: profile.display_name.split(" ")[0] };

  let done: string[];
  try {
    if (!hasAnthropicKey()) throw new AiUnavailable("");
    done = await quickAdd(admin, ctx, input);
  } catch (err) {
    if (!(err instanceof AiUnavailable) && !(err instanceof Anthropic.APIError)) throw err;
    if (err instanceof AiUnavailable && err.message) return { ok: false, error: err.message };
    // Without Claude: everything goes on the shopping list.
    const items = input.split(/,|\bog\b|\n/).map((s) => s.trim()).filter(Boolean);
    await callTool({ admin, householdId: ctx.householdId, userId: ctx.userId }, "legg_til_varer", { varer: items });
    done = [`${items.length} ${items.length === 1 ? "vare" : "varer"} på handlelisten`];
  }
  revalidatePath("/", "layout");
  if (!done.length) return { ok: false, error: "Fant ingenting å legge inn." };
  const sentence = done.length > 1 ? `${done.slice(0, -1).join(", ")} og ${done[done.length - 1]}` : done[0];
  return { ok: true, message: `La inn ${sentence}.` };
}
