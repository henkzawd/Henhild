import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { hasAnthropicKey } from "@/lib/ai/config";
import { loadBudget, monthIncome } from "@/lib/budget/server";
import { ALL_CATEGORIES, SPENDING } from "@/lib/budget/categories";
import { kr } from "@/lib/subscriptions";
import { cn } from "@/lib/utils";
import { todayInOslo } from "@/lib/dates";
import { foodSettings } from "@/lib/shopping/prices-server";
import { monthOrders } from "@/lib/shopping/order";
import { monthGoal } from "@/lib/shopping/prices";
import { OdaMonth } from "./oda-month";
import { AdvicePanel, BudgetSettingsForm, CategoryPicker, DeleteTransactions, UploadBudgetFiles } from "./budget-client";

export const metadata: Metadata = { title: "Budsjett" };
export const maxDuration = 120;

const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("nb-NO", { month: "long", year: "numeric" });

export default async function BudgetPage({ searchParams }: { searchParams: Promise<{ mnd?: string }> }) {
  const profile = await requireProfile();
  const { mnd } = await searchParams;
  const supabase = await createClient();
  const budget = await loadBudget(supabase, profile.household_id);
  const month = budget.months.find((m) => m.month === mnd) ?? budget.months[0] ?? null;
  const { settings } = budget;
  const thisMonth = todayInOslo().slice(0, 7);
  const [food, orders] = await Promise.all([
    foodSettings(supabase, profile.household_id),
    monthOrders(supabase, profile.household_id, thisMonth),
  ]);

  return (
    <>
      <PageHeader title="Budsjett" subtitle={month ? monthName(month.month) : undefined} />
      <div className="space-y-6 px-5 pb-10 text-sm">
        <OdaMonth month={thisMonth} orders={orders} goal={monthGoal(food.weekGoal)} />
        {!month && (
          <p className="text-base text-muted-foreground">
            Last opp kontoutskrifter (CSV) for de siste månedene, og fyll inn omtrent hva dere tjener og hvor mye dere vil ha igjen.
            Da ser dere hva pengene går til måned for måned, og Claude kan gi råd om hva som lønner seg å endre.
          </p>
        )}

        {month && (
          <>
            {budget.months.length > 1 && (
              <nav className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1">
                {budget.months.map((m) => (
                  <Link
                    key={m.month}
                    href={`/budsjett?mnd=${m.month}`}
                    className={cn(
                      "shrink-0 rounded-full border px-3 py-1.5",
                      m.month === month.month ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface",
                    )}
                  >
                    {monthName(m.month)}
                  </Link>
                ))}
              </nav>
            )}

            <Summary
              income={monthIncome(budget, month)}
              incomeIsGuess={settings.income_nok === null}
              spent={month.spent}
              goal={settings.savings_goal_nok}
            />

            <section>
              <h2 className="mb-2 text-lg font-medium">Hva pengene gikk til</h2>
              <ul className="space-y-3 rounded-lg border border-border bg-surface p-4">
                {SPENDING.filter((c) => month.byCategory[c] || settings.limits[c]).map((c) => {
                  const spent = Math.round(month.byCategory[c] ?? 0);
                  const limit = settings.limits[c];
                  const over = limit ? spent - limit : 0;
                  return (
                    <li key={c}>
                      <div className="flex justify-between gap-3">
                        <span>{c}</span>
                        <span className="tabular-nums">
                          {kr(spent)}
                          {limit ? <span className="text-muted-foreground"> av {kr(limit)}</span> : null}
                        </span>
                      </div>
                      {limit ? (
                        <>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                            <div
                              className={cn("h-full rounded-full", over > 0 ? "bg-danger" : "bg-success")}
                              style={{ width: `${Math.min(100, (spent / limit) * 100)}%` }}
                            />
                          </div>
                          {over > 0 && <p className="mt-1 text-xs text-danger">{kr(over)} over grensen</p>}
                        </>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="rounded-lg border border-border bg-surface p-4">
              <div className="flex justify-between gap-3">
                <h2 className="font-medium">Abonnementer</h2>
                <span className="tabular-nums">{kr(budget.subscriptionsPerMonth)} / mnd</span>
              </div>
              <p className="mt-1 text-muted-foreground">
                {budget.subscriptions.length
                  ? `${budget.subscriptions.length} registrerte. Dyrest: ${budget.subscriptions
                      .slice(0, 3)
                      .map((s) => `${s.name} (${kr(s.perMonth)})`)
                      .join(", ")}.`
                  : "Ingen registrert ennå."}{" "}
                <Link href="/abonnementer" className="underline">
                  Se alle
                </Link>
              </p>
            </section>

            {(month.merchants["Annet"]?.length ?? 0) > 0 && (
              <section>
                <h2 className="text-lg font-medium">Hva er «Annet»?</h2>
                <p className="mb-2 text-muted-foreground">Velg riktig kategori, så huskes det for alle måneder.</p>
                <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
                  {month.merchants["Annet"].slice(0, 10).map((m) => (
                    <li key={m.key} className="flex items-center gap-3 px-4 py-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{m.example}</span>
                        <span className="text-xs text-muted-foreground">
                          {m.count} {m.count === 1 ? "gang" : "ganger"}, {kr(m.total)}
                        </span>
                      </span>
                      <CategoryPicker merchantKey={m.key} categories={ALL_CATEGORIES} />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {hasAnthropicKey() && <AdvicePanel />}
          </>
        )}

        <BudgetSettingsForm settings={settings} categories={[...SPENDING]} />
        <UploadBudgetFiles />
        {budget.transactionCount > 0 && <DeleteTransactions count={budget.transactionCount} />}
      </div>
    </>
  );
}

function Summary({ income, incomeIsGuess, spent, goal }: { income: number; incomeIsGuess: boolean; spent: number; goal: number | null }) {
  const left = Math.round(income - spent);
  const diff = goal !== null ? left - goal : null;
  return (
    <section className="grid grid-cols-3 gap-2 text-center">
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs text-muted-foreground">Inn{incomeIsGuess ? " (konto)" : ""}</p>
        <p className="mt-1 font-medium tabular-nums">{kr(income)}</p>
      </div>
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs text-muted-foreground">Brukt</p>
        <p className="mt-1 font-medium tabular-nums">{kr(spent)}</p>
      </div>
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs text-muted-foreground">Igjen</p>
        <p className={cn("mt-1 font-medium tabular-nums", left < 0 && "text-danger")}>{kr(left)}</p>
      </div>
      {diff !== null && (
        <p className={cn("col-span-3 text-sm", diff < 0 ? "text-danger" : "text-success")}>
          {diff < 0 ? `${kr(-diff)} under sparemålet på ${kr(goal!)}` : `Sparemålet på ${kr(goal!)} er nådd, med ${kr(diff)} ekstra`}
        </p>
      )}
    </section>
  );
}
