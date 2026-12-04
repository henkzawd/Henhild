import type { Metadata } from "next";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { addDays, formatDay, mondayOf, todayInOslo, weekNumber } from "@/lib/dates";
import { hasAnthropicKey } from "@/lib/ai/config";
import { AiMenuButton } from "./ai-menu-button";
import { MealIdeas } from "./meal-ideas";
import { WeekActions, RemoveEntryButton } from "./week-actions";

export const metadata: Metadata = { title: "Ukesmeny" };
export const maxDuration = 300;

type Entry = {
  id: string;
  date: string;
  title: string | null;
  note: string | null;
  recipe: { id: string; title: string; total_minutes: number | null } | null;
};
type Plan = { id: string; week_start: string; status: "draft" | "approved" | "shopped"; entries: Entry[] };

const STATUS: Record<Plan["status"], string> = {
  draft: "Forslag",
  approved: "Godkjent",
  shopped: "Handlet",
};

export default async function MenuPage() {
  const today = todayInOslo();
  const thisWeek = mondayOf(today);
  const nextWeek = addDays(thisWeek, 7);

  const supabase = await createClient();
  const { data } = await supabase
    .from("meal_plans")
    .select("id, week_start, status, entries:meal_plan_entries(id, date, title, note, recipe:recipes(id, title, total_minutes))")
    .in("week_start", [thisWeek, nextWeek]);
  const plans = (data ?? []) as unknown as Plan[];

  return (
    <div className="space-y-8 px-5 pb-10">
      {[thisWeek, nextWeek].map((week) => (
        <Week
          key={week}
          weekStart={week}
          today={today}
          plan={plans.find((p) => p.week_start === week) ?? null}
          label={week === thisWeek ? "Denne uken" : "Neste uke"}
          ai={hasAnthropicKey()}
        />
      ))}

      {hasAnthropicKey() && <MealIdeas />}

      <section className="rounded-lg border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <Sparkles className="mt-0.5 size-5 shrink-0 text-accent" />
          <div className="text-sm">
            <p className="font-medium">Forslag hver fredag</p>
            <p className="mt-1 text-muted-foreground">
              Claude foreslår en ukesmeny fredag morgen, med retter som deler ingredienser og det dere
              har likt best, og enklere middager de kveldene en av dere er borte. Dere godkjenner eller
              justerer, og så lages handlelisten.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}

function Week({
  weekStart,
  today,
  plan,
  label,
  ai,
}: {
  weekStart: string;
  today: string;
  plan: Plan | null;
  label: string;
  ai: boolean;
}) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-lg font-medium">
          {label} <span className="text-sm font-normal text-muted-foreground">· uke {weekNumber(weekStart)}</span>
        </h2>
        {plan && (
          <span className="rounded-full bg-accent-soft px-3 py-1 text-xs">{STATUS[plan.status]}</span>
        )}
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
        {days.map((date) => {
          const entry = plan?.entries.find((e) => e.date === date);
          const isToday = date === today;
          return (
            <li key={date} className="flex min-h-14 items-center gap-3 px-4 py-2">
              <span className={`w-16 shrink-0 text-sm ${isToday ? "font-medium text-accent" : "text-muted-foreground"}`}>
                {formatDay(date, { weekday: "short", day: "numeric" })}
              </span>
              <span className="min-w-0 flex-1">
                {entry?.recipe ? (
                  <Link href={`/mat/oppskrifter/${entry.recipe.id}`} className="block truncate">
                    {entry.recipe.title}
                  </Link>
                ) : entry?.title ? (
                  <span className="block truncate">{entry.title}</span>
                ) : (
                  <span className="text-muted-foreground/60">–</span>
                )}
              </span>
              {entry && plan?.status === "draft" && <RemoveEntryButton entryId={entry.id} />}
            </li>
          );
        })}
      </ul>
      {plan && plan.status !== "shopped" && plan.entries.length > 0 && <WeekActions planId={plan.id} status={plan.status} />}
      {!plan && (
        <p className="mt-2 text-sm text-muted-foreground">
          Ingen meny ennå. Velg «Planlegg» på en{" "}
          <Link href="/mat/oppskrifter" className="underline">
            oppskrift
          </Link>
          .
        </p>
      )}
      {ai && (!plan || plan.status === "draft") && <AiMenuButton weekStart={weekStart} replace={!!plan?.entries.length} />}
    </section>
  );
}
