import { createAdminClient } from "@/lib/supabase/admin";
import { cronSecret, safeEqual } from "@/lib/push/server";
import { addDays, mondayOf, todayInOslo } from "@/lib/dates";
import { hasAnthropicKey } from "@/lib/ai/config";
import { proposeMenu } from "@/lib/ai/menu";
import { eveningEvents } from "@/lib/calendar/server";

export const maxDuration = 300;

/**
 * Saturday morning: Claude proposes next week's dinners for every household that has no menu yet,
 * taking the calendar into account. Saving the proposal sends "Ukesmenyen er klar" to the family.
 */
export async function POST(request: Request) {
  const admin = createAdminClient();
  const secret = await cronSecret(admin);
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !safeEqual(given, secret)) return new Response("Unauthorized", { status: 401 });
  if (!hasAnthropicKey()) return Response.json({ skipped: "no key" });

  const weekStart = addDays(mondayOf(todayInOslo()), 7);
  const { data: households } = await admin.from("households").select("id");
  const results: Record<string, string> = {};
  for (const h of households ?? []) {
    const { data: plan } = await admin
      .from("meal_plans")
      .select("id, entries:meal_plan_entries(id)")
      .eq("household_id", h.id)
      .eq("week_start", weekStart)
      .maybeSingle();
    if (plan && ((plan.entries as unknown[]) ?? []).length) {
      results[h.id] = "har meny";
      continue;
    }
    const { data: member } = await admin.from("profiles").select("id").eq("household_id", h.id).order("created_at").limit(1).maybeSingle();
    if (!member) continue;
    try {
      const calendar = await eveningEvents(admin, h.id, weekStart);
      await proposeMenu(admin, { householdId: h.id, userId: member.id }, weekStart, "", calendar);
      results[h.id] = "forslag laget";
    } catch (err) {
      results[h.id] = err instanceof Error ? err.message : "feil";
    }
  }
  return Response.json({ weekStart, results });
}
