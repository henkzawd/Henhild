import { createAdminClient } from "@/lib/supabase/admin";
import { cronSecret, deliverPush, safeEqual } from "@/lib/push/server";
import { addDays, todayInOslo } from "@/lib/dates";
import { osloParts } from "@/lib/tasks/recurrence";
import { dinnerTitle, todayEvents, todaySummary } from "@/lib/today";
import { loadRunningLow } from "@/lib/shopping/running-low-server";
import { daysUntil, describeLeft, neededReminder } from "@/lib/wishes/needed";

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

  // "Trengs innen": one line per household, a month and a week before the date, and on the day.
  const neededByHousehold = new Map<string, string>();
  const remindedWishes: { id: string; stage: string; household: string }[] = [];
  const households = [...new Set((people ?? []).map((p) => p.household_id as string))];
  if (households.length) {
    const { data: wishes } = await admin
      .from("wishes")
      .select("id, household_id, title, needed_by, needed_reminded, last_price, last_store")
      .in("household_id", households)
      .eq("status", "active")
      .not("needed_by", "is", null);
    for (const w of wishes ?? []) {
      const stage = neededReminder(w.needed_by, w.needed_reminded, today);
      if (!stage) continue;
      const price = w.last_price !== null ? `, ${Math.round(Number(w.last_price))} kr${w.last_store ? ` hos ${w.last_store}` : ""}` : "";
      const line = `${w.title} trengs ${describeLeft(daysUntil(today, w.needed_by))}${price}`;
      const before = neededByHousehold.get(w.household_id);
      neededByHousehold.set(w.household_id, before ? `${before}; ${line}` : line);
      remindedWishes.push({ id: w.id, stage, household: w.household_id });
    }
  }

  const lowByHousehold = new Map<string, string[]>();
  const missed = new Set<string>(); // households where someone did not get it
  const told = new Set<string>();
  const brief = async (person: { id: string; household_id: string }) => {
    if (!lowByHousehold.has(person.household_id)) {
      // Only things that ran low today, so the same item isn't repeated every morning.
      const low = await loadRunningLow(admin, person.household_id, today).catch(() => []);
      lowByHousehold.set(
        person.household_id,
        low.filter((i) => i.daysSince === Math.max(1, Math.round(i.intervalDays * 0.85))).map((i) => i.name),
      );
    }
    const [s, events] = await Promise.all([todaySummary(admin, person.household_id, person.id, today), todayEvents(admin, person.household_id, today)]);
    const lines: string[] = [];
    const dinner = dinnerTitle(s.dinner);
    if (dinner) lines.push(`Middag: ${dinner}`);
    if (s.startTonight) lines.push(`I kveld: gjør klar ${s.startTonight.title} til i morgen`);
    if (s.myTaskCount) lines.push(`${s.myTaskCount} ${s.myTaskCount === 1 ? "oppgave" : "oppgaver"} i dag`);
    if (events.today.length) {
      lines.push(
        events.today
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
    const needed = neededByHousehold.get(person.household_id);
    if (needed) lines.push(needed);
    const low = lowByHousehold.get(person.household_id) ?? [];
    if (low.length) lines.push(`Snart tomt: ${low.slice(0, 3).join(", ")}`);
    if (renewingToday.length) lines.push(`Om to uker: ${renewingToday.map((r) => r.name).join(", ")}`);
    if (!lines.length) return; // Nothing worth a notification.
    const res = await deliverPush(admin, [person.id], { title: "I dag", body: lines.join(" · "), url: "/", tag: `morgen-${today}` });
    sent += res.sent;
    (res.unreached.length ? missed : told).add(person.household_id);
  };
  for (const person of (people ?? []) as { id: string; household_id: string }[]) {
    try {
      await brief(person);
    } catch (err) {
      // One person's trouble must not cost the other their morning message.
      console.error("Morning brief failed", err);
      missed.add(person.household_id);
    }
  }
  for (const r of remindedWishes) {
    // Nobody got it: the same reminder comes again tomorrow.
    if (missed.has(r.household) && !told.has(r.household)) continue;
    await admin.from("wishes").update({ needed_reminded: r.stage }).eq("id", r.id);
  }
  return Response.json({ sent });
}
