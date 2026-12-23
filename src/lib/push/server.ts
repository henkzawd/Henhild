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

/**
 * Signed token so the "Gjort"/"Utsett" buttons on a notification only work for that task, and only for the round
 * it was sent for: once the task has moved on, an old notification does nothing.
 */
export function actionToken(secret: string, taskId: string, dueAt: string | null) {
  const round = dueAt === null ? "0" : String(Date.parse(dueAt));
  return `${round}.${createHmac("sha256", secret).update(`task:${taskId}:${round}`).digest("base64url")}`;
}

/** "ok" for the current round, "old" for a real token from an earlier round, "invalid" for anything else. */
export function checkActionToken(secret: string, taskId: string, dueAt: string | null, token: string): "ok" | "old" | "invalid" {
  if (safeEqual(token, actionToken(secret, taskId, dueAt))) return "ok";
  const round = token.match(/^(\d{1,15})\./)?.[1];
  if (!round) return "invalid";
  const then = round === "0" ? null : new Date(Number(round)).toISOString();
  return safeEqual(token, actionToken(secret, taskId, then)) ? "old" : "invalid";
}

export type PushPayload = {
  title: string;
  body: string;
  url: string;
  tag?: string;
  taskId?: string;
  token?: string;
};

/** Whether a failed push may work a little later (the push service is down or busy, or there was no answer). */
export function isTemporaryPushError(status: number | undefined) {
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

export type PushResult = {
  sent: number;
  /** People who have a phone registered, but got nothing because of a temporary error. */
  unreached: string[];
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends to every registered device of the given people, with a few quick tries. Removes devices that are gone. */
export async function deliverPush(admin: SupabaseClient, userIds: string[], payload: PushPayload): Promise<PushResult> {
  if (!userIds.length) return { sent: 0, unreached: [] };
  const [keys, { data: subs, error }] = await Promise.all([
    vapidKeys(admin),
    admin.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth").in("user_id", userIds),
  ]);
  if (error) return { sent: 0, unreached: [...userIds] };
  const reached = new Set<string>();
  const failed = new Set<string>();
  let sent = 0;
  await Promise.all(
    (subs ?? []).map(async (s) => {
      for (let attempt = 1; ; attempt++) {
        try {
          await webpush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            JSON.stringify(payload),
            {
              vapidDetails: { subject: "https://3skift.vercel.app", publicKey: keys.publicKey, privateKey: keys.privateKey },
              TTL: 60 * 60 * 12,
              urgency: "normal",
              timeout: 10_000,
            },
          );
          sent++;
          reached.add(s.user_id as string);
          return;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            await admin.from("push_subscriptions").delete().eq("id", s.id);
            return;
          }
          if (!isTemporaryPushError(status)) {
            console.error("Push refused", status);
            return;
          }
          if (attempt === 3) {
            console.error("Push failed", status ?? (err as Error).message);
            failed.add(s.user_id as string);
            return;
          }
          await wait(attempt * 700);
        }
      }
    }),
  );
  return { sent, unreached: [...failed].filter((id) => !reached.has(id)) };
}

/** How many devices got it. For messages that aren't worth sending later. */
export async function sendPush(admin: SupabaseClient, userIds: string[], payload: PushPayload) {
  return (await deliverPush(admin, userIds, payload)).sent;
}
