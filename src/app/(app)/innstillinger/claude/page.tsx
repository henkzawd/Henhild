import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/session";
import { TOOLS } from "@/lib/mcp/tools";
import { ConnectorKeys } from "./connector-keys";
import { AiBudget } from "./ai-budget";
import { createAdminClient } from "@/lib/supabase/admin";
import { aiBudget } from "@/lib/ai/run";
import { hasAnthropicKey } from "@/lib/ai/config";

export const metadata: Metadata = { title: "Koble til Claude" };

export default async function ClaudePage() {
  const profile = await requireProfile();
  const budget = await aiBudget(createAdminClient(), profile.household_id);
  const supabase = await createClient();
  const { data } = await supabase
    .from("api_tokens")
    .select("id, name, created_at, last_used_at")
    .is("revoked_at", null)
    .order("created_at", { ascending: false });

  return (
    <>
      <PageHeader title="Koble til Claude" />
      <div className="space-y-6 px-5 pb-10 text-sm">
        <p className="text-base text-muted-foreground">
          Med koblingen kan Claude lese og endre handlelisten, oppgavene og ukesmenyen for dere, for eksempel
          «legg melk og bleier på handlelisten» eller «lag ukesmeny for neste uke». Alt Claude gjør, merkes med «Claude».
        </p>
        <ConnectorKeys keys={data ?? []} />
        <AiBudget spent={budget.spent} budget={budget.budget} hasKey={hasAnthropicKey()} />
        <details className="rounded-lg border border-border bg-surface p-4">
          <summary className="cursor-pointer font-medium">Hva Claude kan gjøre ({TOOLS.length} ting)</summary>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-muted-foreground">
            {TOOLS.map((t) => (
              <li key={t.name}>{t.description.split(". ")[0]}.</li>
            ))}
          </ul>
        </details>
      </div>
    </>
  );
}
