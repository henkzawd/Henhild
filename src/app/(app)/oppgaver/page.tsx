import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { PushSetup } from "@/components/push-setup";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { todayInOslo } from "@/lib/dates";
import { TASK_COLUMNS, type TaskRow } from "@/lib/tasks/core";
import { TaskList, type Member } from "./task-list";

export const metadata: Metadata = { title: "Oppgaver" };

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ oppgave?: string }> }) {
  const profile = await requireProfile();
  const { oppgave } = await searchParams;
  const supabase = await createClient();
  const [{ data: tasks }, { data: members }, { data: done }] = await Promise.all([
    supabase.from("tasks").select(TASK_COLUMNS).is("completed_at", null).order("due_at", { nullsFirst: false }),
    supabase.from("profiles").select("id, display_name, avatar_color").order("created_at"),
    supabase
      .from("task_completions")
      .select("id, completed_at, completed_by, task:tasks(id, title, recurrence)")
      .order("completed_at", { ascending: false })
      .limit(15),
  ]);

  return (
    <>
      <PageHeader
        title="Oppgaver"
        action={
          <Link href="/oppgaver/ny" className={buttonVariants({ size: "sm" })}>
            <Plus /> Ny
          </Link>
        }
      />
      <div className="px-5 pb-4">
        <PushSetup compact />
      </div>
      <TaskList
        tasks={(tasks ?? []) as TaskRow[]}
        members={(members ?? []) as Member[]}
        me={profile.id}
        today={todayInOslo()}
        focusId={oppgave ?? null}
        history={(done ?? []) as unknown as History[]}
      />
    </>
  );
}

type History = { id: string; completed_at: string; completed_by: string | null; task: { id: string; title: string } | null };
