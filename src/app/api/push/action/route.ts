import { createAdminClient } from "@/lib/supabase/admin";
import { actionToken, cronSecret, safeEqual } from "@/lib/push/server";
import { completeTask, TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";
import { snoozeUntil, type SnoozePreset } from "@/lib/tasks/snooze";

/** The "Gjort" and "Utsett" buttons on a notification. Signed per task, so no login is needed. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | { taskId?: string; action?: string; token?: string; preset?: SnoozePreset }
    | null;
  if (!body?.taskId || !body.token) return new Response("Bad request", { status: 400 });

  const admin = createAdminClient();
  const secret = await cronSecret(admin);
  if (!secret || !safeEqual(body.token, actionToken(secret, body.taskId))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { data } = await admin.from("tasks").select(TASK_COLUMNS).eq("id", body.taskId).maybeSingle();
  const task = data as TaskRow | null;
  if (!task || task.completed_at) return Response.json({ ok: true });

  if (body.action === "done") {
    // Credit whoever the task was for; the notification does not say which phone tapped it.
    await completeTask(admin, task, task.assignee_id ?? task.created_by);
    await admin.from("activity_log").insert({
      household_id: task.household_id,
      user_id: null,
      source: "app",
      action: "completed_task_from_push",
      entity: "task",
      entity_id: task.id,
    });
  } else if (body.action === "snooze") {
    const until = snoozeUntil(body.preset ?? "1h");
    await admin.from("tasks").update({ snoozed_until: until.toISOString(), notified_at: null }).eq("id", task.id);
  } else {
    return new Response("Bad request", { status: 400 });
  }
  return Response.json({ ok: true });
}
