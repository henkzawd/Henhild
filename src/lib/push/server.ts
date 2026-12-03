import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import webpush from "web-push";
import type { SupabaseClient } from "@supabase/supabase-js";

async function config(admin: SupabaseClient, keys: string[]) {
  const { data } = await admin.from("app_config").select("key, value").in("key", keys);
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value as string]));
}

/**
 * Push keys are made by the app itself the first time they are needed and kept in the
 * database, so nobody has to create or paste them.
 */
export async function vapidKeys(admin: SupabaseClient) {
  let c = await config(admin, ["vapid_public", "vapid_private"]);
  if (!c.vapid_public || !c.vapid_private) {
    const fresh = webpush.generateVAPIDKeys();
    await admin.from("app_config").upsert(
      [
        { key: "vapid_public", value: fresh.publicKey },
        { key: "vapid_private", value: fresh.privateKey },
      ],
      { onConflict: "key", ignoreDuplicates: true },
    );
    c = await config(admin, ["vapid_public", "vapid_private"]);
  }
  return { publicKey: c.vapid_public, privateKey: c.vapid_private };
}

export async function cronSecret(admin: SupabaseClient) {
  return (await config(admin, ["cron_secret"])).cron_secret ?? null;
}

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Signed token so the "Gjort"/"Utsett" buttons on a notification only work for that task. */
export function actionToken(secret: string, taskId: string) {
  return createHmac("sha256", secret).update(`task:${taskId}`).digest("base64url");
}

export type PushPayload = {
  title: string;
  body: string;
  url: string;
  tag?: string;
  taskId?: string;
  token?: string;
};

/** Sends to every registered device of the given people. Removes devices that are gone. */
export async function sendPush(admin: SupabaseClient, userIds: string[], payload: PushPayload) {
  if (!userIds.length) return 0;
  const keys = await vapidKeys(admin);
  const { data: subs } = await admin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .in("user_id", userIds);
  let sent = 0;
  await Promise.all(
    (subs ?? []).map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payload),
          {
            vapidDetails: { subject: "https://3skift.vercel.app", publicKey: keys.publicKey, privateKey: keys.privateKey },
            TTL: 60 * 60 * 12,
            urgency: "normal",
          },
        );
        sent++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await admin.from("push_subscriptions").delete().eq("id", s.id);
      }
    }),
  );
  return sent;
}
