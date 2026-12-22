import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { foodSettings, weekKind } from "@/lib/shopping/prices-server";
import { inFreezer } from "./server";

const KINDS = { besok: "besøk: spør eller anslå hvor mange de blir, og hvilke dager", spesiell: "spesiell uke: den kan koste mer" } as const;

/** What whoever plans the week should know besides recipes and calendar. */
export async function planningFacts(supabase: SupabaseClient, householdId: string, weekStart: string) {
  const [food, kind, freezer] = await Promise.all([foodSettings(supabase, householdId), weekKind(supabase, householdId, weekStart), inFreezer(supabase, householdId, weekStart)]);
  return {
    kosthold: food.diet ?? "ikke oppgitt",
    ukesmaal_kr: food.weekGoal,
    uka_er_merket: kind ? KINDS[kind] : null,
    i_fryseren: freezer,
  };
}
