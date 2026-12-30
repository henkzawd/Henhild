import { Suspense } from "react";
import Link from "next/link";
import { CalendarDays, ChefHat, ChevronRight, Gift, Moon, Repeat, ShoppingBasket, ShoppingCart, TrendingDown } from "lucide-react";
import { daysUntil, describeLeft } from "@/lib/wishes/needed";
import { formatDay } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { PushSetup } from "@/components/push-setup";
import { requireProfile } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatLongDate, greeting, todayInOslo } from "@/lib/dates";
import { describeTime } from "@/lib/recipes/time";
import { joinNames } from "@/lib/recipes/meals";
import { dinnerTitle, todayEvents, todaySummary, weekShop } from "@/lib/today";
import type { HouseholdEvent } from "@/lib/calendar/server";
import { TodayTasks } from "./today-tasks";
import { QuickAdd } from "./quick-add";
import { hasAnthropicKey } from "@/lib/ai/config";
import { loadRunningLow } from "@/lib/shopping/running-low-server";
import { RunningLowList } from "./handleliste/snart-tomt/running-low-list";

// The text box can ask Claude and fetch recipe pages.
export const maxDuration = 120;

export default async function TodayPage() {
  const profile = await requireProfile();
  const firstName = profile.display_name.split(" ")[0];
  const now = new Date();
  const today = todayInOslo(now);
  const supabase = await createClient();
  const [s, { count: calendarCount }, runningLow, shop] = await Promise.all([
    todaySummary(supabase, profile.household_id, profile.id, today),
    supabase.from("calendar_feeds").select("id", { count: "exact", head: true }),
    loadRunningLow(supabase, profile.household_id, today, 5),
    weekShop(supabase, profile.household_id, today),
  ]);
  const time = describeTime(s.dinner?.recipe?.total_minutes ?? null, s.dinner?.recipe?.active_minutes ?? null);
  const tomorrow = dinnerTitle(s.dinnerTomorrow);

  return (
    <>
      <PageHeader subtitle={formatLongDate(now)} title={`${greeting(now)}, ${firstName}`} />
      <div className="space-y-6 px-5 pb-10">
        <QuickAdd claude={hasAnthropicKey()} />
        <PushSetup compact />

        {shop && (
          <Link href={shop.href} className="flex items-center gap-3 rounded-lg border border-border bg-accent-soft p-4 active:opacity-80">
            <ShoppingBasket className="size-5 shrink-0" strokeWidth={1.5} />
            <span className="flex-1">
              <span className="block font-medium">{shop.title}</span>
              <span className="block text-sm text-muted-foreground">{shop.text}</span>
            </span>
            <ChevronRight className="size-5 text-muted-foreground" strokeWidth={1.5} />
          </Link>
        )}

        <Section title="Middag" href="/mat" icon={<ChefHat />}>
          {s.dinner ? (
            <Link
              href={s.dinner.recipe ? `/mat/oppskrifter/${s.dinner.recipe.id}?dag=${today}` : "/mat"}
              className="block rounded-lg border border-border bg-surface p-4 active:bg-muted"
            >
              <p className="text-lg font-medium">{dinnerTitle(s.dinner)}</p>
              {s.dinner.sides.length > 0 && <p className="text-sm">Med {joinNames(s.dinner.sides.map((x) => x.recipe.title))}</p>}
              {time && (
                <p className="mt-1 text-sm text-muted-foreground">
                  {time.total} min{time.active !== null && time.waiting ? ` · ${time.active} min aktiv` : ""}
                  {time.label ? ` · ${time.label.toLowerCase()}` : ""}
                </p>
              )}
              {s.dinner.note && <p className="mt-1 text-sm text-muted-foreground">{s.dinner.note}</p>}
            </Link>
          ) : (
            <p className="text-sm text-muted-foreground">
              Ingen middag planlagt i dag.{" "}
              <Link href="/mat" className="underline">
                Se ukesmenyen
              </Link>
            </p>
          )}
          {s.startTonight && (
            <Link href={s.startTonight.href} className="mt-2 flex items-start gap-2 rounded-lg bg-accent-soft p-3 text-sm">
              <Moon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>I kveld: gjør klar {s.startTonight.title} til i morgen</span>
            </Link>
          )}
          {tomorrow && <p className="mt-2 text-sm text-muted-foreground">I morgen: {tomorrow}</p>}
        </Section>

        <Section title="Oppgaver i dag" href="/oppgaver">
          {s.tasks.length ? (
            <TodayTasks
              tasks={s.tasks.slice(0, 8).map((t) => ({ id: t.id, title: t.title, due: t.snoozed_until ?? t.due_at, dueAt: t.due_at }))}
              today={today}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Ingenting som haster i dag.</p>
          )}
          {s.tasks.length > 8 && (
            <Link href="/oppgaver" className="mt-2 block text-sm underline">
              {s.tasks.length - 8} til …
            </Link>
          )}
        </Section>

        <Section title="Kalender" icon={<CalendarDays />} href={calendarCount ? undefined : "/innstillinger/kalender"}>
          {!calendarCount ? (
            <Link href="/innstillinger/kalender" className="block rounded-lg border border-dashed border-border p-4 text-sm">
              <span className="font-medium">Koble til kalenderen</span>
              <span className="block text-muted-foreground">
                Se dagens avtaler her, og få ukesmenyer som passer med kveldene deres.
              </span>
            </Link>
          ) : (
            // Everything else on the page is shown without waiting for Google or Apple.
            <Suspense fallback={<p className="text-sm text-muted-foreground">Henter avtalene …</p>}>
              <Calendar householdId={profile.household_id} today={today} />
            </Suspense>
          )}
        </Section>

        <RunningLowList
          items={runningLow.map(({ key, name, buyWhere, store, intervalDays, daysSince }) => ({ key, name, buyWhere, store, intervalDays, daysSince }))}
        />

        {s.neededSoon.length > 0 && (
          <Section title="Trengs snart" icon={<Gift />} href="/onsker">
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
              {s.neededSoon.map((w) => {
                const left = daysUntil(today, w.needed_by);
                return (
                  <li key={w.id}>
                    <Link href={`/onsker?onske=${w.id}`} className="block px-4 py-3 active:bg-muted">
                      <span className="flex justify-between gap-3">
                        <span className="font-medium">{w.title}</span>
                        {w.last_price !== null && <span className="tabular-nums">{Math.round(w.last_price).toLocaleString("nb-NO")} kr</span>}
                      </span>
                      <span className={`block text-xs ${left <= 7 ? "text-danger" : "text-muted-foreground"}`}>
                        Innen {formatDay(w.needed_by, { day: "numeric", month: "short" })} ({describeLeft(left)})
                        {w.last_store ? ` · billigst nå hos ${w.last_store}` : ""}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Section>
        )}

        {s.priceAlerts.length > 0 && (
          <Section title="Prisvarsler" icon={<TrendingDown />} href="/onsker">
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
              {s.priceAlerts.map((w) => (
                <li key={w.id}>
                  <Link href={`/onsker?onske=${w.id}`} className="block px-4 py-3 active:bg-muted">
                    <span className="flex justify-between gap-3">
                      <span className="font-medium">{w.title}</span>
                      {w.last_price !== null && <span className="tabular-nums">{Math.round(w.last_price).toLocaleString("nb-NO")} kr</span>}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {[w.last_store, w.deal_note].filter(Boolean).join(" · ")}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {s.renewals.length > 0 && (
          <Section title="Snart trekk" icon={<Repeat />} href="/abonnementer">
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
              {s.renewals.map((r) => {
                const binding = r.binding_until && r.binding_until <= (r.next_charge ?? "9999") ? r.binding_until : null;
                const day = binding ?? r.next_charge!;
                return (
                  <li key={r.id} className="flex justify-between gap-3 px-4 py-3">
                    <span>
                      <span className="block font-medium">{r.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {binding ? "Bindingstiden går ut" : "Fornyes"} {formatDay(day, { weekday: "short", day: "numeric", month: "short" })}
                      </span>
                    </span>
                    <span className="tabular-nums">{Math.round(r.amount_nok).toLocaleString("nb-NO")} kr</span>
                  </li>
                );
              })}
            </ul>
          </Section>
        )}

        <Link
          href="/handleliste"
          className="flex items-center gap-3 rounded-lg border border-border bg-surface p-4 active:bg-muted"
        >
          <ShoppingCart className="size-5 text-muted-foreground" strokeWidth={1.5} />
          <span className="flex-1">
            {s.shoppingLeft ? `${s.shoppingLeft} ${s.shoppingLeft === 1 ? "vare" : "varer"} på handlelisten` : "Handlelisten er tom"}
          </span>
          <ChevronRight className="size-5 text-muted-foreground" strokeWidth={1.5} />
        </Link>
      </div>
    </>
  );
}

async function Calendar({ householdId, today }: { householdId: string; today: string }) {
  const events = await todayEvents(createAdminClient(), householdId, today);
  return (
    <>
      <Events events={events.today} empty="Ingen avtaler i dag." />
      {events.tomorrow.length > 0 && (
        <>
          <p className="mb-1 mt-4 text-sm text-muted-foreground">I morgen</p>
          <Events events={events.tomorrow} />
        </>
      )}
    </>
  );
}

function Section({
  title,
  href,
  icon,
  children,
}: {
  title: string;
  href?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-lg font-medium [&_svg]:size-5 [&_svg]:text-muted-foreground">
          {icon}
          {title}
        </h2>
        {href && (
          <Link href={href} className="text-sm text-muted-foreground underline">
            Se alle
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function Events({ events, empty }: { events: HouseholdEvent[]; empty?: string }) {
  if (!events.length) return empty ? <p className="text-sm text-muted-foreground">{empty}</p> : null;
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
      {events.map((e, i) => (
        <li key={i} className="flex gap-3 px-4 py-3">
          <span className="w-12 shrink-0 text-sm tabular-nums text-muted-foreground">{e.time ?? "Hele dagen"}</span>
          <span className="min-w-0 flex-1">
            <span className="block">{e.title}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {[e.owner, e.location].filter(Boolean).join(" · ")}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
