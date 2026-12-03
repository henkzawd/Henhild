import { createAdminClient } from "@/lib/supabase/admin";
import { cronSecret, safeEqual, sendPush } from "@/lib/push/server";
import { addDays, todayInOslo } from "@/lib/dates";
import { osloParts } from "@/lib/tasks/recurrence";
import { dinnerTitle, todaySummary } from "@/lib/today";

export const maxDuration = 60;

/**
 * Morning push at 07:00 Oslo time: today's dinner, tasks and calendar in one notification.
 * The database calls this at 05 and 06 UTC; only the call that lands at 07 Oslo time sends.
 */
export async function POST(request: Request) {
  const admin = createAdminClient();
  const secret = await cronSecret(admin);
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !safeEqual(given, secret)) return new Response("Unauthorized", { status: 401 });

  const now = new Date();
  const force = new URL(request.url).searchParams.get("naa") === "1";
  if (osloParts(now).hour !== 7 && !force) return Response.json({ skipped: true });

  const today = todayInOslo(now);
  const { data: people } = await admin.from("profiles").select("id, household_id").eq("morning_brief_enabled", true);
  let sent = 0;
  for (const person of people ?? []) {
    const s = await todaySummary(admin, admin, person.household_id, person.id, today);
    const lines: string[] = [];
    const dinner = dinnerTitle(s.dinner);
    if (dinner) lines.push(`Middag: ${dinner}`);
    if (s.myTaskCount) lines.push(`${s.myTaskCount} ${s.myTaskCount === 1 ? "oppgave" : "oppgaver"} i dag`);
    if (s.eventsToday.length) {
      lines.push(
        s.eventsToday
          .slice(0, 3)
          .map((e) => `${e.time ?? ""} ${e.title}`.trim())
          .join(", "),
      );
    }
    if (s.priceAlerts.length) {
      const w = s.priceAlerts[0];
      lines.push(`Prisvarsel: ${w.title}${w.last_price !== null ? ` ${Math.round(w.last_price)} kr` : ""}`);
    }
    const renewingToday = s.renewals.filter((r) => r.next_charge === addDays(today, 14) || r.binding_until === addDays(today, 14));
    if (renewingToday.length) lines.push(`Om to uker: ${renewingToday.map((r) => r.name).join(", ")}`);
    if (!lines.length) continue; // Nothing worth a notification.
    sent += await sendPush(admin, [person.id], { title: "I dag", body: lines.join(" · "), url: "/", tag: `morgen-${today}` });
  }
  return Response.json({ sent });
}
