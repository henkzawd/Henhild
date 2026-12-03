import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { createTask } from "../actions";
import { EMPTY_TASK, TaskForm } from "../task-form";

export const metadata: Metadata = { title: "Ny oppgave" };

export default async function NewTaskPage() {
  await requireProfile();
  const supabase = await createClient();
  const { data: members } = await supabase.from("profiles").select("id, display_name").order("created_at");
  return (
    <>
      <PageHeader title="Ny oppgave" />
      <TaskForm action={createTask} initial={EMPTY_TASK} members={members ?? []} submitLabel="Lagre oppgaven" />
    </>
  );
}
