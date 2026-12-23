import { createAdminClient } from "@/lib/supabase/admin";
import { actionToken, cronSecret, deliverPush, safeEqual } from "@/lib/push/server";
import { TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";

/** How long a reminder is tried again when the push service doesn't answer. */
const RETRY_MINUTES = 30;

/**
 * Called every minute by the database (pg_cron) when reminders are due.
 * Sends one push per due task to whoever it is for, then marks it as notified. Whoever could not be reached is
 * tried again the next minutes, without bothering the one who already got it.
 */
export async function POST(request: Request) {
  const admin = createAdminClient();
  const secret = await cronSecret(admin);
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !safeEqual(given, secret)) return new Response("Unauthorized", { status: 401 });

  const now = new Date().toISOString();
  const { data } = await admin
    .from("tasks")
    .select(TASK_COLUMNS)
    .eq("remind", true)
    .is("completed_at", null)
    .or(`due_at.lte.${now},snoozed_until.lte.${now}`)
    .limit(500);

  const due = ((data ?? []) as TaskRow[]).filter((t) => {
    const at = t.snoozed_until ?? t.due_at;
    return !!at && at <= now && (!t.notified_at || t.notified_at < at);
  });

  let sent = 0;
  for (const task of due) {
    let recipients: string[];
    if (task.notify_pending?.length) recipients = task.notify_pending;
    else if (task.is_private && task.created_by) recipients = [task.created_by];
    else if (task.assignee_id) recipients = [task.assignee_id];
    else {
      const { data: members } = await admin.from("profiles").select("id").eq("household_id", task.household_id);
      recipients = (members ?? []).map((m) => m.id as string);
    }
    const { data: people } = await admin
      .from("profiles")
      .select("id")
      .in("id", recipients)
      .eq("notify_tasks", true);

    const res = await deliverPush(
      admin,
      (people ?? []).map((p) => p.id as string),
      {
        title: task.title,
        body: task.snoozed_until ? "Utsatt påminnelse" : task.notes?.slice(0, 120) || "Påminnelse fra 3. skift",
        url: `/oppgaver?oppgave=${task.id}`,
        tag: `task-${task.id}`,
        taskId: task.id,
        token: actionToken(secret, task.id, task.due_at),
      },
    );
    sent += res.sent;
    const late = Date.now() - Date.parse(task.snoozed_until ?? task.due_at!) > RETRY_MINUTES * 60_000;
    await admin
      .from("tasks")
      .update(res.unreached.length && !late ? { notify_pending: res.unreached } : { notified_at: new Date().toISOString(), notify_pending: null })
      .eq("id", task.id);
  }

  return Response.json({ due: due.length, sent });
}
