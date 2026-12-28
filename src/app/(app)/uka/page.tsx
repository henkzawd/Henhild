import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { requireProfile } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDays, formatDay, mondayOf, todayInOslo, weekNumber } from "@/lib/dates";
import { weekSummary } from "@/lib/week";
import { kr } from "@/lib/subscriptions";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Uka" };

export default async function WeekPage({ searchParams }: { searchParams: Promise<{ uke?: string }> }) {
  const profile = await requireProfile();
  const { uke } = await searchParams;
  const today = todayInOslo();
  const thisWeek = mondayOf(today);
  const nextWeek = addDays(thisWeek, 7);
  // From Friday on, the coming week is the interesting one.
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  const defaultWeek = weekday === 0 || weekday >= 5 ? nextWeek : thisWeek;
  const week = uke === "denne" ? thisWeek : uke === "neste" ? nextWeek : defaultWeek;

  // Calendar addresses are only readable by the server, so the summary uses the server client for this household.
  const w = await weekSummary(createAdminClient(), profile.household_id, profile.id, week, today);
  const day = (d: string) => formatDay(d, { weekday: "long", day: "numeric", month: "short" });

  return (
    <>
      <PageHeader title={`Uke ${weekNumber(week)}`} subtitle={week === thisWeek ? "Denne uka" : "Neste uke"} />
      <div className="space-y-6 px-5 pb-10 text-sm">
        <nav className="flex gap-2">
          {[
            ["denne", thisWeek, "Denne uka"],
            ["neste", nextWeek, "Neste uke"],
          ].map(([key, start, label]) => (
            <Link
              key={key}
              href={`/uka?uke=${key}`}
              className={cn("rounded-full border px-3 py-1.5", start === week ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface")}
            >
              {label}
            </Link>
          ))}
        </nav>

        <section>
          <h2 className="mb-2 text-lg font-medium">
            Middager{w.planStatus === "draft" && <span className="ml-2 text-sm font-normal text-muted-foreground">forslag, ikke godkjent</span>}
          </h2>
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {w.dinners.map((d) => {
              const evening = w.evenings.filter((e) => e.startDate <= d.date && d.date <= e.endDate);
              return (
                <li key={d.date} className="px-4 py-2">
                  <div className="flex justify-between gap-3">
                    <span className="capitalize text-muted-foreground">{formatDay(d.date, { weekday: "short" })}</span>
                    <span className="flex-1 text-right">
                      {d.title ? (
                        d.recipeId ? (
                          <Link href={`/mat/oppskrifter/${d.recipeId}?dag=${d.date}`} className="underline">
                            {d.title}
                          </Link>
                        ) : (
                          d.title
                        )
                      ) : (
                        <span className="text-muted-foreground/60">–</span>
                      )}
                      {d.minutes ? <span className="text-muted-foreground"> · {d.minutes} min</span> : null}
                    </span>
                  </div>
                  {evening.length > 0 && (
                    <p className="mt-0.5 text-right text-xs text-muted-foreground">
                      {evening.map((e) => `${e.time ?? ""} ${e.title}${e.owner ? ` (${e.owner})` : ""}`.trim()).join(", ")}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {!w.dinners.some((d) => d.title) && (
            <p className="mt-2 text-muted-foreground">
              Ingen meny ennå.{" "}
              <Link href="/mat" className="underline">
                Lag en
              </Link>
              .
            </p>
          )}
        </section>

        <section>
          <h2 className="mb-2 text-lg font-medium">Oppgaver</h2>
          {w.tasks.length ? (
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {w.tasks.map((t) => (
                <li key={t.id} className="flex justify-between gap-3 px-4 py-2">
                  <span className={t.mine ? "" : "text-muted-foreground"}>{t.title}</span>
                  <span className="shrink-0 capitalize text-muted-foreground">{formatDay(t.day, { weekday: "short" })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">Ingen oppgaver med dato denne uka.</p>
          )}
        </section>

        {w.charges.length > 0 && (
          <section>
            <h2 className="mb-2 text-lg font-medium">Trekk</h2>
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {w.charges.map((c) => (
                <li key={c.name + c.date} className="flex justify-between gap-3 px-4 py-2">
                  <span>{c.name}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {kr(c.amount)} · {day(c.date)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h2 className="mb-2 text-lg font-medium">Pengene så langt denne måneden</h2>
          {w.money ? (
            <div className="rounded-lg border border-border bg-surface p-4">
              <p>
                Brukt {kr(w.money.spent)}
                {w.money.lastDate && <span className="text-muted-foreground"> (kontoutskrift til {day(w.money.lastDate)})</span>}
              </p>
              <ul className="mt-2 space-y-1">
                {w.money.categories.slice(0, 6).map((c) => (
                  <li key={c.name} className="flex justify-between gap-3">
                    <span>{c.name}</span>
                    <span className={cn("tabular-nums", c.limit && c.spent > c.limit ? "text-danger" : "text-muted-foreground")}>
                      {kr(c.spent)}
                      {c.limit ? ` av ${kr(c.limit)}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
              <Link href="/budsjett" className="mt-2 inline-block underline">
                Til budsjettet
              </Link>
            </div>
          ) : (
            <p className="text-muted-foreground">
              Ingen kontoutskrift for denne måneden ennå.{" "}
              <Link href="/budsjett" className="underline">
                Last opp
              </Link>
              .
            </p>
          )}
        </section>
      </div>
    </>
  );
}
