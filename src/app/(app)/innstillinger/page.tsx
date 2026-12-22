import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { ThemePicker } from "@/components/theme/theme-picker";
import { PushSetup } from "@/components/push-setup";
import { requireProfile } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { foodSettings } from "@/lib/shopping/prices-server";
import { FoodSettingsForm } from "./food-settings";
import { NotificationPrefs } from "./notification-prefs";

export const metadata: Metadata = { title: "Innstillinger" };

export default async function SettingsPage() {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { data: prefs } = await supabase
    .from("profiles")
    .select("morning_brief_enabled, weekly_summary_enabled, notify_tasks")
    .eq("id", profile.id)
    .single();
  const food = await foodSettings(supabase, profile.household_id);
  return (
    <>
      <PageHeader title="Innstillinger" />
      <section className="mb-8 px-5">
        <h2 className="mb-3 text-lg font-medium">Varsler</h2>
        <PushSetup />
        <NotificationPrefs initial={{ morning_brief_enabled: prefs?.morning_brief_enabled ?? true, weekly_summary_enabled: prefs?.weekly_summary_enabled ?? true, notify_tasks: prefs?.notify_tasks ?? true }} />
      </section>
      <section className="mb-8 px-5">
        <h2 className="mb-3 text-lg font-medium">Mat og handling</h2>
        <FoodSettingsForm weekGoal={food.weekGoal} diet={food.diet ?? ""} />
        <Link href="/handleliste/snart-tomt" className="mt-3 flex h-14 items-center rounded-lg border border-border bg-surface px-4 active:bg-muted">
          Faste varer
        </Link>
      </section>
      <section className="mb-8 px-5">
        <h2 className="mb-3 text-lg font-medium">Koblinger</h2>
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
          <li>
            <Link href="/innstillinger/kalender" className="flex h-14 items-center px-4 active:bg-muted">
              Kalender
            </Link>
          </li>
          <li>
            <Link href="/innstillinger/claude" className="flex h-14 items-center px-4 active:bg-muted">
              Claude (kobling og månedsgrense)
            </Link>
          </li>
        </ul>
      </section>
      <section className="px-5">
        <h2 className="mb-1 text-lg font-medium">Tema</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          Valget gjelder bare denne telefonen.{" "}
          <Link href="/temaer" className="underline">
            Sammenlign alle tre
          </Link>
          .
        </p>
        <ThemePicker />
      </section>
    </>
  );
}
