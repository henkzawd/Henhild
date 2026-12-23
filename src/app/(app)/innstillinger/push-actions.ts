"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { must } from "@/lib/supabase/must";
import { requireProfile } from "@/lib/session";
import { sendPush, vapidKeys } from "@/lib/push/server";

type Sub = { endpoint?: string; keys?: { p256dh?: string; auth?: string } };

export async function getPushPublicKey(): Promise<string | null> {
  await requireProfile();
  try {
    return (await vapidKeys(createAdminClient())).publicKey ?? null;
  } catch {
    return null;
  }
}

export async function savePushSubscription(sub: Sub, userAgent: string) {
  const profile = await requireProfile();
  if (!sub.endpoint || !sub.keys?.p256dh || !sub.keys.auth) return { ok: false as const, error: "Ugyldig abonnement." };
  // A phone can change hands between us; the latest sign-in owns the device.
  const admin = createAdminClient();
  await admin.from("push_subscriptions").delete().eq("endpoint", sub.endpoint).neq("user_id", profile.id);
  const supabase = await createClient();
  const { error } = await supabase.from("push_subscriptions").upsert(
    { endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, user_agent: userAgent.slice(0, 300) },
    { onConflict: "endpoint" },
  );
  if (error) return { ok: false as const, error: "Kunne ikke lagre varslene. Prøv igjen." };
  return { ok: true as const };
}

export async function removePushSubscription(endpoint: string) {
  await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("push_subscriptions").delete().eq("endpoint", endpoint));
  return { ok: true as const };
}

export async function sendTestPush() {
  const profile = await requireProfile();
  const sent = await sendPush(createAdminClient(), [profile.id], {
    title: "Varsler virker",
    body: "Slik ser påminnelsene fra 3. skift ut.",
    url: "/oppgaver",
    tag: "test",
  });
  return sent > 0
    ? { ok: true as const, message: "Testvarsel sendt." }
    : { ok: false as const, error: "Fant ingen telefon å sende til. Slå på varsler først." };
}

/** Which notifications this person wants. */
export async function setNotificationPrefs(prefs: { morning_brief_enabled?: boolean; weekly_summary_enabled?: boolean; notify_tasks?: boolean }) {
  const profile = await requireProfile();
  const supabase = await createClient();
  must(await supabase.from("profiles").update(prefs).eq("id", profile.id));
}
