import { createAdminClient } from "@/lib/supabase/admin";
import { cronSecret, safeEqual, sendPush } from "@/lib/push/server";
import { addDays, mondayOf, todayInOslo } from "@/lib/dates";
import { osloParts } from "@/lib/tasks/recurrence";
import { weekPushLine, weekSummary } from "@/lib/week";

export const maxDuration = 60;

/**
 * Sunday 19:00 Oslo time: the week ahead in one notification, opening the "Uka" page.
 * The database calls this at 17 and 18 UTC on Sundays; only the call that lands at 19 Oslo time sends.
 */
export async function POST(request: Request) {
  const admin = createAdminClient();
  const secret = await cronSecret(admin);
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !safeEqual(given, secret)) return new Response("Unauthorized", { status: 401 });

  const now = new Date();
  const force = new URL(request.url).searchParams.get("naa") === "1";
  if (osloParts(now).hour !== 19 && !force) return Response.json({ skipped: true });

  const today = todayInOslo(now);
  const nextWeek = addDays(mondayOf(today), 7);
  const { data: people } = await admin.from("profiles").select("id, household_id").eq("weekly_summary_enabled", true);
  let sent = 0;
  for (const person of people ?? []) {
    try {
      const w = await weekSummary(admin, person.household_id, person.id, nextWeek, today);
      sent += await sendPush(admin, [person.id], { title: "Neste uke", body: weekPushLine(w), url: "/uka", tag: `uke-${nextWeek}` });
    } catch (err) {
      console.error("Weekly summary failed", err); // the other one still gets theirs
    }
  }
  return Response.json({ sent });
}
