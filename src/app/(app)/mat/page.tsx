import { Fragment } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { GripVertical, Sparkles } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { addDays, formatDay, mondayOf, todayInOslo, weekNumber } from "@/lib/dates";
import { hasAnthropicKey } from "@/lib/ai/config";
import { AiMenuButton } from "./ai-menu-button";
import { MealIdeas } from "./meal-ideas";
import { GuestForm, MenuPrices, WeekActions } from "./week-actions";
import { WeekList, type Day, type StartEarly } from "./week-list";
import { WeekMark } from "@/components/week-mark";
import { WeekSteps } from "@/components/week-steps";
import { requireProfile } from "@/lib/session";
import { describeRest, leftoverTitle, type ExtraUse } from "@/lib/menu/leftovers";
import { needsDayBefore } from "@/lib/menu/day-before";
import { menuCosts, type DinnerCost, type MenuCosts } from "@/lib/menu/server";
import { kroner, roundTen } from "@/lib/shopping/prices";
import { foodSettings, type WeekKind } from "@/lib/shopping/prices-server";

export const metadata: Metadata = { title: "Ukesmeny" };
export const maxDuration = 300;

type Entry = {
  id: string;
  date: string;
  title: string | null;
  note: string | null;
  adults: number;
  children: number;
  extra_portions: number;
  extra_use: ExtraUse | null;
  leftover_of: string | null;
  recipe: { id: string; title: string; total_minutes: number | null; one_off: boolean; tags: string[]; steps: string[] } | null;
  sides: { recipe: { id: string; title: string } }[];
};
type Plan = { id: string; week_start: string; status: "draft" | "approved" | "shopped"; entries: Entry[] };

const STATUS: Record<Plan["status"], string> = {
  draft: "Forslag",
  approved: "Godkjent",
  shopped: "Bestilt",
};
const startEarly = (e: Entry | null | undefined): StartEarly | null =>
  e?.recipe && needsDayBefore(e.recipe) ? { title: e.recipe.title, href: `/mat/oppskrifter/${e.recipe.id}?dag=${e.date}` } : null;
const longDay = (date: string) => formatDay(date, { weekday: "long" });

export default async function MenuPage({ searchParams }: PageProps<"/mat">) {
  // Just chose a dish somewhere else: open that day on what can stand beside it.
  const { tilbehor } = await searchParams;
  const sidesFor = typeof tilbehor === "string" ? tilbehor : null;
  const profile = await requireProfile();
  const today = todayInOslo();
  const thisWeek = mondayOf(today);
  const nextWeek = addDays(thisWeek, 7);

  const supabase = await createClient();
  const [{ data }, { data: marks }, food] = await Promise.all([
    supabase
      .from("meal_plans")
      .select(
        "id, week_start, status, entries:meal_plan_entries(id, date, title, note, adults, children, extra_portions, extra_use, leftover_of, recipe:recipes(id, title, total_minutes, one_off, tags, steps), sides:meal_plan_sides(recipe:recipes(id, title)))",
      )
      .in("week_start", [thisWeek, nextWeek]),
    supabase.from("week_marks").select("week_start, kind").in("week_start", [thisWeek, nextWeek]),
    foodSettings(supabase, profile.household_id),
  ]);
  const plans = (data ?? []) as unknown as Plan[];
  const costs = new Map(
    await Promise.all(plans.filter((p) => p.entries.length).map(async (p) => [p.id, await menuCosts(supabase, profile.household_id, p.id)] as const)),
  );
  // From Friday, and whenever a proposal is waiting, next week is what they come here for.
  const nextFirst =
    [5, 6, 0].includes(new Date(`${today}T12:00:00Z`).getUTCDay()) || plans.some((p) => p.week_start === nextWeek && p.status === "draft" && p.entries.length > 0);

  return (
    <div className="space-y-8 px-5 pb-10">
      {(nextFirst ? [nextWeek, thisWeek] : [thisWeek, nextWeek]).map((week) => {
        const plan = plans.find((p) => p.week_start === week) ?? null;
        return (
          <Week
            key={week}
            weekStart={week}
            today={today}
            plan={plan}
            // Sunday evening may belong to Monday's dish.
            dayAfter={startEarly(plans.flatMap((p) => p.entries).find((e) => e.date === addDays(week, 7)))}
            cost={(plan && costs.get(plan.id)) ?? null}
            goal={food.weekGoal}
            kind={(marks?.find((m) => m.week_start === week)?.kind as WeekKind | undefined) ?? null}
            label={week === thisWeek ? "Denne uken" : "Neste uke"}
            ai={hasAnthropicKey()}
            sidesFor={sidesFor}
          />
        );
      })}

      {hasAnthropicKey() && <MealIdeas />}

      <section className="rounded-lg border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <Sparkles className="mt-0.5 size-5 shrink-0 text-accent" />
          <div className="text-sm">
            <p className="font-medium">Forslag hver fredag</p>
            <p className="mt-1 text-muted-foreground">
              Claude foreslår en ukesmeny fredag morgen, med retter dere har likt, et par store porsjoner
              som blir til flere måltider, og enkle ferdigmiddager de kveldene en av dere er borte. Dere
              godkjenner eller bytter, og så lages handlelisten.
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
  dayAfter,
  cost,
  goal,
  kind,
  label,
  ai,
  sidesFor,
}: {
  weekStart: string;
  today: string;
  plan: Plan | null;
  dayAfter: StartEarly | null;
  cost: MenuCosts | null;
  goal: number;
  kind: WeekKind | null;
  label: string;
  ai: boolean;
  sidesFor: string | null;
}) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const entries = plan?.entries ?? [];
  const nextUp = weekStart > today;
  const rows = days.map((date): Day => {
    const entry = entries.find((e) => e.date === date) ?? null;
    const source = entry?.leftover_of ? entries.find((e) => e.id === entry.leftover_of) : null;
    const title = !entry ? null : source ? leftoverTitle(source.recipe?.title ?? source.title ?? "Rester", longDay(source.date)) : (entry.recipe?.title ?? entry.title ?? "Middag");
    return {
      date,
      startEarly: startEarly(entry),
      entry: entry && {
        id: entry.id,
        title: title!,
        isRecipe: !!entry.recipe,
        oneOff: entry.recipe?.one_off ?? false,
        adults: entry.adults,
        children: entry.children,
        extraUse: Number(entry.extra_portions) > 0 ? entry.extra_use : null,
      },
      label: (
        <span className={`w-14 shrink-0 text-sm ${date === today ? "font-medium text-accent" : "text-muted-foreground"}`}>
          {formatDay(date, { weekday: "short", day: "numeric" })}
        </span>
      ),
      content: (
        <>
          {entry?.recipe ? (
            <Link href={`/mat/oppskrifter/${entry.recipe.id}?dag=${date}`} className="block">
              {title}
            </Link>
          ) : title ? (
            <span className="block">{title}</span>
          ) : (
            <span className="text-muted-foreground/60">–</span>
          )}
          {entry && entry.sides.length > 0 && (
            <span className="block text-sm text-muted-foreground">
              Med{" "}
              {entry.sides.map(({ recipe }, i) => (
                <Fragment key={recipe.id}>
                  {i > 0 && ", "}
                  <Link href={`/mat/oppskrifter/${recipe.id}`} className="underline decoration-border underline-offset-4">
                    {recipe.title}
                  </Link>
                </Fragment>
              ))}
            </span>
          )}
          {entry && <Details entry={entry} rest={entries.find((e) => e.leftover_of === entry.id) ?? null} cost={cost?.dinners[entry.id] ?? null} />}
        </>
      ),
    };
  });
  return (
    <section>
      {nextUp && plan?.status === "draft" && entries.length > 0 && (
        <div className="mb-3">
          <WeekSteps step={1} />
        </div>
      )}
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-lg font-medium">
          {label} <span className="text-sm font-normal text-muted-foreground">· uke {weekNumber(weekStart)}</span>
        </h2>
        {plan && entries.length > 0 && <span className="rounded-full bg-accent-soft px-3 py-1 text-xs">{STATUS[plan.status]}</span>}
      </div>
      {cost && plan?.status !== "shopped" && (
        <p className="mb-2 text-sm text-muted-foreground">
          {cost.week.total > 0 && (
            <>
              {cost.hasFixed ? "Middager og faste varer" : "Middagene"} blir ca.{" "}
              <span className="font-medium tabular-nums text-foreground">{roundTen(cost.week.total).toLocaleString("nb-NO")}</span> av {kroner(goal)}
              {cost.week.missing > 0 && ` · ${cost.week.missing} uten pris`}
            </>
          )}
          {ai && <MenuPrices key={plan?.id} lines={cost.unpriced} />}
        </p>
      )}
      {nextUp && plan?.status !== "shopped" && (
        <div className="mb-3">
          <WeekMark weekStart={weekStart} kind={kind} />
        </div>
      )}
      {nextUp && plan?.status === "draft" && entries.length > 1 && (
        <p className="mb-2 flex items-center gap-1 text-sm text-muted-foreground">
          Dra i <GripVertical className="size-4 text-foreground/70" aria-label="ikonet med prikker" /> for å bytte plass på to middager.
        </p>
      )}
      <WeekList days={rows} dayAfter={dayAfter} ordered={plan?.status === "shopped"} ai={ai} sidesFor={sidesFor} />
      {kind === "besok" && nextUp && plan?.status !== "shopped" && (
        <GuestForm days={entries.map(({ id, date, adults, children }) => ({ id, date, adults, children })).sort((a, b) => a.date.localeCompare(b.date))} />
      )}
      {plan && plan.status !== "shopped" && entries.length > 0 && <WeekActions planId={plan.id} status={plan.status} />}
      {ai && (!plan || plan.status === "draft") && <AiMenuButton weekStart={weekStart} replace={entries.length > 0} />}
    </section>
  );
}

/** The small print under a dinner: big batch, how many eat when it isn't the usual, and about what it costs. */
function Details({ entry, rest, cost }: { entry: Entry; rest: Entry | null; cost: DinnerCost | null }) {
  const big = Number(entry.extra_portions) > 0;
  const people =
    entry.adults === 2 && entry.children === 1
      ? null
      : [entry.adults ? `${entry.adults} ${entry.adults === 1 ? "voksen" : "voksne"}` : null, entry.children ? `${entry.children} barn` : null].filter(Boolean).join(" og ");
  const price =
    !cost || entry.leftover_of
      ? null
      : cost.meals > 1
        ? `ca. ${kroner(roundTen(cost.total))}, ${kroner(roundTen(cost.perMeal))} per måltid`
        : `ca. ${kroner(roundTen(cost.total))}`;
  const facts = [big ? `Stor porsjon, ${describeRest(entry.extra_use, rest && longDay(rest.date))}` : null, people, price].filter(Boolean);
  if (!facts.length && !entry.note) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      {facts.join(" · ")}
      {entry.note && <span className="block">{entry.note}</span>}
    </span>
  );
}
