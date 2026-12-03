import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";
import { osloParts } from "@/lib/tasks/recurrence";
import { deleteTask, updateTask } from "../actions";
import { TaskForm, type TaskFormValues } from "../task-form";

export const metadata: Metadata = { title: "Endre oppgave" };

const z = (n: number) => String(n).padStart(2, "0");

export default async function EditTaskPage({ params }: { params: Promise<{ id: string }> }) {
  await requireProfile();
  const { id } = await params;
  const supabase = await createClient();
  const [{ data }, { data: members }] = await Promise.all([
    supabase.from("tasks").select(TASK_COLUMNS).eq("id", id).maybeSingle(),
    supabase.from("profiles").select("id, display_name").order("created_at"),
  ]);
  if (!data) notFound();
  const t = data as TaskRow;
  const p = t.due_at ? osloParts(new Date(t.due_at)) : null;
  const weeks = t.recurrence === "after_done" && t.recurrence_interval % 7 === 0;
  const initial: TaskFormValues = {
    title: t.title,
    notes: t.notes ?? "",
    date: p ? `${p.year}-${z(p.month)}-${z(p.day)}` : "",
    time: p ? `${z(p.hour)}:${z(p.minute)}` : "18:00",
    recurrence: t.recurrence,
    interval: weeks ? t.recurrence_interval / 7 : t.recurrence_interval,
    intervalUnit: weeks ? "weeks" : "days",
    who: t.rotate ? "rotate" : (t.assignee_id ?? "both"),
    remind: t.remind,
    isPrivate: t.is_private,
    checklist: t.checklist.map((c) => c.text).join("\n"),
  };

  return (
    <>
      <PageHeader title="Endre oppgave" />
      <TaskForm action={updateTask.bind(null, id)} initial={initial} members={members ?? []} submitLabel="Lagre endringene" />
      <form action={deleteTask.bind(null, id)} className="px-5 pb-10">
        <button className="text-sm text-danger underline">Slett oppgaven</button>
      </form>
    </>
  );
}
