import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { todayInOslo } from "@/lib/dates";
import { kr, monthlyAmount, SUBSCRIPTION_COLUMNS, upcomingCharge, type Subscription } from "@/lib/subscriptions";
import type { BankAnalysis } from "@/lib/ai/bank";
import { SubscriptionList } from "./subscription-list";
import { BankUpload } from "./bank-upload";

export const metadata: Metadata = { title: "Abonnementer" };
export const maxDuration = 300;

export default async function SubscriptionsPage() {
  await requireProfile();
  const supabase = await createClient();
  const [{ data }, { data: imports }, { data: people }] = await Promise.all([
    supabase.from("subscriptions").select(SUBSCRIPTION_COLUMNS).order("name"),
    supabase
      .from("bank_imports")
      .select("id, filename, transactions, from_date, to_date, analysis, created_at")
      .order("created_at", { ascending: false })
      .limit(1),
    supabase.from("profiles").select("id, display_name").order("display_name"),
  ]);
  const members = (people ?? []).map((p) => ({ id: p.id as string, name: (p.display_name as string).split(" ")[0] }));
  const subs = ((data ?? []) as Subscription[]).map((s) => ({
    ...s,
    amount_nok: Number(s.amount_nok),
    next_charge: upcomingCharge(s.next_charge, s.billing, todayInOslo()),
  }));
  const active = subs.filter((s) => s.active);
  const perMonth = active.reduce((sum, s) => sum + monthlyAmount(s.amount_nok, s.billing), 0);
  const latest = imports?.[0] ?? null;

  return (
    <>
      <PageHeader title="Abonnementer" />
      <div className="space-y-8 px-5 pb-10">
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-border bg-surface p-4">
            <p className="text-sm text-muted-foreground">Per måned</p>
            <p className="text-2xl font-medium tabular-nums">{kr(perMonth)}</p>
          </div>
          <div className="rounded-lg border border-border bg-surface p-4">
            <p className="text-sm text-muted-foreground">Per år</p>
            <p className="text-2xl font-medium tabular-nums">{kr(perMonth * 12)}</p>
          </div>
        </div>

        <SubscriptionList subscriptions={subs} today={todayInOslo()} members={members} />

        <BankUpload
          latest={
            latest
              ? {
                  filename: latest.filename as string | null,
                  transactions: latest.transactions as number,
                  from: latest.from_date as string,
                  to: latest.to_date as string,
                  analysis: latest.analysis as BankAnalysis,
                }
              : null
          }
          known={subs.map((s) => s.name.toLowerCase())}
        />
      </div>
    </>
  );
}
