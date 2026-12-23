"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { completeTask, sameTime, TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";
import { fromOsloParts, type Recurrence } from "@/lib/tasks/recurrence";
import { osloDate } from "@/lib/tasks/group";
import { snoozeUntil, SNOOZE_LABELS, type SnoozePreset } from "@/lib/tasks/snooze";

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

const RECURRENCES: Recurrence[] = ["none", "daily", "weekly", "monthly", "yearly", "after_done"];

function readForm(form: FormData, myId: string) {
  const title = String(form.get("title") ?? "").trim();
  const date = String(form.get("date") ?? "");
  const time = String(form.get("time") ?? "") || "18:00";
  let due_at: string | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const [year, month, day] = date.split("-").map(Number);
    const [hour, minute] = time.split(":").map(Number);
    due_at = fromOsloParts({ year, month, day, hour: hour || 0, minute: minute || 0 }).toISOString();
  }
  const rec = String(form.get("recurrence") ?? "none") as Recurrence;
  const recurrence = RECURRENCES.includes(rec) ? rec : "none";
  let interval = Math.round(Number(form.get("interval")) || 1);
  if (recurrence === "after_done" && form.get("interval_unit") === "weeks") interval *= 7;
  interval = Math.min(3650, Math.max(1, interval));

  const who = String(form.get("who") ?? "both");
  const checklist = String(form.get("checklist") ?? "")
    .split("\n")
    .map((t) => t.trim())
    .filter(Boolean)
    .map((text) => ({ text, done: false }));

  return {
    title,
    notes: String(form.get("notes") ?? "").trim() || null,
    due_at,
    recurrence,
    recurrence_interval: interval,
    assignee_id: who === "both" ? null : who === "rotate" ? myId : who,
    rotate: who === "rotate",
    remind: form.get("remind") === "on",
    is_private: form.get("private") === "on",
    checklist,
  };
}

export async function createTask(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const profile = await requireProfile();
  const data = readForm(form, profile.id);
  if (!data.title) return { ok: false, error: "Oppgaven trenger et navn." };
  if (data.recurrence !== "none" && !data.due_at) return { ok: false, error: "Gjentakende oppgaver trenger en første dato." };
  const supabase = await createClient();
  const { error } = await supabase.from("tasks").insert(data);
  if (error) return { ok: false, error: "Kunne ikke lagre. Prøv igjen." };
  revalidatePath("/oppgaver");
  redirect("/oppgaver");
}

export async function updateTask(id: string, _prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const profile = await requireProfile();
  const data = readForm(form, profile.id);
  if (!data.title) return { ok: false, error: "Oppgaven trenger et navn." };
  if (data.recurrence !== "none" && !data.due_at) return { ok: false, error: "Gjentakende oppgaver trenger en dato." };
  const supabase = await createClient();
  const { data: existing } = await supabase.from("tasks").select("checklist, due_at, month_day").eq("id", id).single();
  // Keep ticks on checklist lines that are unchanged.
  const done = new Set(((existing?.checklist ?? []) as { text: string; done: boolean }[]).filter((c) => c.done).map((c) => c.text));
  const { error } = await supabase
    .from("tasks")
    .update({
      ...data,
      checklist: data.checklist.map((c) => ({ ...c, done: done.has(c.text) })),
      notified_at: null,
      snoozed_until: null,
      // "Den 31." is remembered through short months, until someone picks another date.
      month_day: existing?.due_at && data.due_at && osloDate(existing.due_at) === osloDate(data.due_at) ? existing.month_day : null,
    })
    .eq("id", id);
  if (error) return { ok: false, error: "Kunne ikke lagre. Prøv igjen." };
  revalidatePath("/oppgaver");
  redirect("/oppgaver");
}

/** One-line quick add: no date, for both. */
export async function quickAddTask(title: string): Promise<ActionResult> {
  await requireProfile();
  if (!title.trim()) return { ok: false, error: "Skriv hva som skal gjøres." };
  const supabase = await createClient();
  const { error } = await supabase.from("tasks").insert({ title: title.trim(), remind: false });
  if (error) return { ok: false, error: "Kunne ikke lagre." };
  revalidatePath("/oppgaver");
  return { ok: true };
}

/** dueAt is the round they saw when they tapped. If the other phone has done it since, the next round isn't skipped. */
export async function markDone(id: string, dueAt: string | null): Promise<ActionResult> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("tasks").select(TASK_COLUMNS).eq("id", id).single();
  if (!data) return { ok: false, error: "Fant ikke oppgaven." };
  const task = data as TaskRow;
  const res = task.completed_at || !sameTime(task.due_at, dueAt) ? "already" : await completeTask(supabase, task, profile.id);
  if (res === "failed") return { ok: false, error: `Kunne ikke lagre «${task.title}». Prøv igjen.` };
  revalidatePath("/oppgaver");
  revalidatePath("/");
  if (res === "already") return { ok: true, message: `«${task.title}» var allerede gjort.` };
  return { ok: true, message: task.recurrence === "none" ? "Gjort!" : "Gjort! Neste gang er lagt inn." };
}

export async function reopen(id: string): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("tasks").update({ completed_at: null }).eq("id", id));
  revalidatePath("/oppgaver");
  return { ok: true };
}

export async function snooze(id: string, preset: SnoozePreset): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const until = snoozeUntil(preset);
  const { error } = await supabase
    .from("tasks")
    .update({ snoozed_until: until.toISOString(), notified_at: null })
    .eq("id", id);
  if (error) return { ok: false, error: "Kunne ikke utsette." };
  revalidatePath("/oppgaver");
  return { ok: true, message: `Utsatt: ${SNOOZE_LABELS[preset].toLowerCase()}` };
}

export async function toggleChecklistItem(id: string, index: number, done: boolean): Promise<ActionResult> {
  await requireProfile();
  const supabase = await createClient();
  const { data } = await supabase.from("tasks").select("checklist").eq("id", id).single();
  if (!data) return { ok: false, error: "Fant ikke oppgaven." };
  const list = (data.checklist as { text: string; done: boolean }[]).map((c, i) => (i === index ? { ...c, done } : c));
  must(await supabase.from("tasks").update({ checklist: list }).eq("id", id));
  revalidatePath("/oppgaver");
  return { ok: true };
}

export async function deleteTask(id: string) {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("tasks").delete().eq("id", id));
  revalidatePath("/oppgaver");
  redirect("/oppgaver");
}
