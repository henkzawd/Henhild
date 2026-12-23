import type { SupabaseClient } from "@supabase/supabase-js";
import { dayOfMonth, nextDue, type Recurrence } from "./recurrence";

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
  /** The day of the month it was set to, when a short month has moved it ("den 31."). */
  month_day: number | null;
  remind: boolean;
  snoozed_until: string | null;
  notified_at: string | null;
  /** People who still lack the reminder after a failed push. */
  notify_pending: string[] | null;
  completed_at: string | null;
  source: string;
  created_by: string | null;
  created_at: string;
};

export const TASK_COLUMNS =
  "id, household_id, title, notes, checklist, assignee_id, rotate, is_private, due_at, recurrence, recurrence_interval, month_day, remind, snoozed_until, notified_at, notify_pending, completed_at, source, created_by, created_at";

/** The same moment, whichever way the database or the browser writes it. */
export function sameTime(a: string | null, b: string | null) {
  return a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);
}

export type Completed = "done" | "already" | "failed";

/**
 * Marks a task as done. Recurring tasks move to their next date (checklist reset, and with
 * "bytt på" handed to the other adult); one-off tasks are closed. Works with both the user's
 * client and the server client (push buttons), so household_id is always given explicitly.
 * Only the round the task was read in is done: when the other phone was first, nothing happens ("already").
 */
export async function completeTask(supabase: SupabaseClient, task: TaskRow, userId: string | null, now = new Date()): Promise<Completed> {
  const next = nextDue(task, now);
  let change: Record<string, unknown>;
  if (!next) {
    change = { completed_at: now.toISOString(), snoozed_until: null };
  } else {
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
    const fixedDay = task.recurrence === "monthly" || task.recurrence === "yearly";
    change = {
      due_at: next.toISOString(),
      month_day: fixedDay ? dayOfMonth(task.due_at ? new Date(task.due_at) : now, task.month_day) : null,
      snoozed_until: null,
      notified_at: null,
      assignee_id: assignee,
      checklist: task.checklist.map((c) => ({ ...c, done: false })),
    };
  }

  const update = supabase.from("tasks").update(change).eq("id", task.id).is("completed_at", null);
  const { data, error } = await (task.due_at === null ? update.is("due_at", null) : update.eq("due_at", task.due_at)).select("id");
  if (error) return "failed";
  if (!data?.length) return "already";

  await supabase.from("task_completions").insert({
    household_id: task.household_id,
    task_id: task.id,
    completed_by: userId,
    completed_at: now.toISOString(),
    was_due_at: task.due_at,
  });
  return "done";
}
