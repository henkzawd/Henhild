import type { SupabaseClient } from "@supabase/supabase-js";
import { nextDue, type Recurrence } from "./recurrence";

export type TaskRow = {
  id: string;
  household_id: string;
  title: string;
  notes: string | null;
  checklist: { text: string; done: boolean }[];
  assignee_id: string | null;
  rotate: boolean;
  is_private: boolean;
  due_at: string | null;
  recurrence: Recurrence;
  recurrence_interval: number;
  remind: boolean;
  snoozed_until: string | null;
  notified_at: string | null;
  completed_at: string | null;
  source: string;
  created_by: string | null;
  created_at: string;
};

export const TASK_COLUMNS =
  "id, household_id, title, notes, checklist, assignee_id, rotate, is_private, due_at, recurrence, recurrence_interval, remind, snoozed_until, notified_at, completed_at, source, created_by, created_at";

/**
 * Marks a task as done. Recurring tasks move to their next date (checklist reset, and with
 * "bytt på" handed to the other adult); one-off tasks are closed. Works with both the user's
 * client and the server client (push buttons), so household_id is always given explicitly.
 */
export async function completeTask(supabase: SupabaseClient, task: TaskRow, userId: string | null, now = new Date()) {
  await supabase.from("task_completions").insert({
    household_id: task.household_id,
    task_id: task.id,
    completed_by: userId,
    completed_at: now.toISOString(),
    was_due_at: task.due_at,
  });

  const next = nextDue(task, now);
  if (!next) {
    return supabase.from("tasks").update({ completed_at: now.toISOString(), snoozed_until: null }).eq("id", task.id);
  }

  let assignee = task.assignee_id;
  if (task.rotate) {
    const { data: members } = await supabase
      .from("profiles")
      .select("id")
      .eq("household_id", task.household_id)
      .order("created_at");
    const ids = (members ?? []).map((m) => m.id as string);
    if (ids.length > 1) {
      const current = assignee ?? userId;
      assignee = ids[(ids.indexOf(current ?? "") + 1) % ids.length] ?? ids[0];
    }
  }

  return supabase
    .from("tasks")
    .update({
      due_at: next.toISOString(),
      snoozed_until: null,
      notified_at: null,
      assignee_id: assignee,
      checklist: task.checklist.map((c) => ({ ...c, done: false })),
    })
    .eq("id", task.id);
}
