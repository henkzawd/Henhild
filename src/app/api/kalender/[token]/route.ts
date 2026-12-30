import { needsDayBefore } from "@/lib/menu/day-before";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashToken } from "@/lib/mcp/server";
import { addDays, todayInOslo } from "@/lib/dates";
import { buildIcs, type IcsEvent } from "@/lib/calendar/ics";
import { fromOsloParts } from "@/lib/tasks/recurrence";
import { joinNames } from "@/lib/recipes/meals";
import { describeTime } from "@/lib/recipes/time";

/**
 * Private calendar feed (subscribed to from Google/Apple Calendar): the family's dinners at 17:00,
 * each linking to its recipe, or the tasks with a due time.
 */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const token = (await params).token.replace(/\.ics$/, "");
  const admin = createAdminClient();
  const { data: feed } = await admin
    .from("ics_feeds")
    .select("id, household_id, user_id, kind, revoked_at, last_used_at")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  if (!feed || feed.revoked_at) return new Response("Not found", { status: 404 });
  if (!feed.last_used_at || Date.now() - Date.parse(feed.last_used_at) > 3_600_000) {
    await admin.from("ics_feeds").update({ last_used_at: new Date().toISOString() }).eq("id", feed.id);
  }

  const origin = new URL(request.url).origin;
  const today = todayInOslo();
  const events: IcsEvent[] = [];
  let name: string;

  if (feed.kind === "middag") {
    name = "Middag";
    const { data } = await admin
      .from("meal_plan_entries")
      .select("id, date, title, note, plan:meal_plans!inner(status), recipe:recipes(id, title, total_minutes, active_minutes, tags, steps), sides:meal_plan_sides(recipe:recipes(title))")
      .eq("household_id", feed.household_id)
      .gte("date", addDays(today, -14))
      .lte("date", addDays(today, 35));
    type Row = {
      id: string;
      date: string;
      title: string | null;
      note: string | null;
      plan: { status: string };
      recipe: { id: string; title: string; total_minutes: number | null; active_minutes: number | null; tags: string[]; steps: string[] } | null;
      sides: { recipe: { title: string } }[];
    };
    const rows = (data ?? []) as unknown as Row[];
    for (const e of rows) {
      const title = e.recipe?.title ?? e.title;
      if (!title) continue;
      const [year, month, day] = e.date.split("-").map(Number);
      const start = fromOsloParts({ year, month, day, hour: 17, minute: 0 });
      const minutes = e.recipe?.total_minutes ?? 45;
      const next = rows.find((r) => r.date === addDays(e.date, 1) && needsDayBefore(r.recipe));
      const time = describeTime(e.recipe?.total_minutes ?? null, e.recipe?.active_minutes ?? null);
      const url = e.recipe ? `${origin}/mat/oppskrifter/${e.recipe.id}` : `${origin}/mat`;
      events.push({
        uid: `middag-${e.id}@3skift`,
        start,
        end: new Date(start.getTime() + Math.max(30, minutes) * 60_000),
        title: `${e.plan.status === "draft" ? "Forslag: " : ""}${title}`,
        description: [
          time ? `${time.total} min${time.active !== null ? `, ${time.active} min aktiv` : ""}` : null,
          e.sides.length ? `Ved siden av: ${joinNames(e.sides.map((s) => s.recipe.title))}` : null,
          e.note,
          next ? `I kveld: gjør klar ${next.recipe!.title} til i morgen` : null,
          `Oppskrift: ${url}`,
        ]
          .filter(Boolean)
          .join("\n"),
        url,
      });
    }
  } else {
    name = "Oppgaver";
    const { data } = await admin
      .from("tasks")
      .select("id, title, notes, due_at, snoozed_until, is_private, created_by")
      .eq("household_id", feed.household_id)
      .is("completed_at", null)
      .not("due_at", "is", null)
      .limit(500);
    for (const t of data ?? []) {
      if (t.is_private && t.created_by !== feed.user_id) continue;
      const start = new Date((t.snoozed_until ?? t.due_at) as string);
      events.push({
        uid: `oppgave-${t.id}@3skift`,
        start,
        end: new Date(start.getTime() + 15 * 60_000),
        title: t.title as string,
        description: [t.notes, `${origin}/oppgaver?oppgave=${t.id}`].filter(Boolean).join("\n"),
        url: `${origin}/oppgaver?oppgave=${t.id}`,
      });
    }
  }

  return new Response(buildIcs(name, events), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Cache-Control": "private, max-age=900",
      "Content-Disposition": `inline; filename="${name.toLowerCase()}.ics"`,
    },
  });
}
