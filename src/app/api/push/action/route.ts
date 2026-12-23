import { createAdminClient } from "@/lib/supabase/admin";
import { checkActionToken, cronSecret } from "@/lib/push/server";
import { completeTask, TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";
import { snoozeUntil, type SnoozePreset } from "@/lib/tasks/snooze";

const UUID = /^[0-9a-f-]{36}$/i;

/** The "Gjort" and "Utsett" buttons on a notification. Signed per task, so no login is needed. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | { taskId?: string; action?: string; token?: string; preset?: SnoozePreset }
    | null;
  if (!body?.taskId || !body.token) return new Response("Bad request", { status: 400 });

  const admin = createAdminClient();
  const secret = await cronSecret(admin);
  if (!secret || !UUID.test(body.taskId)) return new Response("Unauthorized", { status: 401 });

  const { data, error } = await admin.from("tasks").select(TASK_COLUMNS).eq("id", body.taskId).maybeSingle();
  if (error) return new Response("Try again", { status: 503 });
  const task = data as TaskRow | null;
  const token = checkActionToken(secret, body.taskId, task?.due_at ?? null, body.token);
  if (token === "invalid") return new Response("Unauthorized", { status: 401 });
  // Deleted, closed, or already done on the other phone: nothing left to do for this notification.
  if (!task || task.completed_at || token === "old") return Response.json({ ok: true, already: true });

  if (body.action === "done") {
    // Credit whoever the task was for; the notification does not say which phone tapped it.
    const res = await completeTask(admin, task, task.assignee_id ?? task.created_by);
    if (res === "failed") return new Response("Try again", { status: 503 });
    if (res === "already") return Response.json({ ok: true, already: true });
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
    const { error: failed } = await admin.from("tasks").update({ snoozed_until: until.toISOString(), notified_at: null }).eq("id", task.id);
    if (failed) return new Response("Try again", { status: 503 });
  } else {
    return new Response("Bad request", { status: 400 });
  }
  return Response.json({ ok: true });
}
