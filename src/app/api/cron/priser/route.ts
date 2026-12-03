import { createAdminClient } from "@/lib/supabase/admin";
import { cronSecret, safeEqual } from "@/lib/push/server";
import { checkWish, isDue, WISH_COLUMNS, type Wish } from "@/lib/wishes/check";

export const maxDuration = 300;

/** Daily price check, called by the database. Wishes not reached today are checked tomorrow. */
export async function POST(request: Request) {
  const admin = createAdminClient();
  const secret = await cronSecret(admin);
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !safeEqual(given, secret)) return new Response("Unauthorized", { status: 401 });

  const started = Date.now();
  const now = new Date();
  const { data } = await admin.from("wishes").select(WISH_COLUMNS).eq("status", "active").limit(500);
  const due = ((data ?? []) as Wish[])
    .filter((w) => isDue(w, now))
    .sort((a, b) => (a.last_checked_at ?? "").localeCompare(b.last_checked_at ?? ""));

  let checked = 0;
  const queue = [...due];
  // Three at a time, and stop starting new checks well before the time limit.
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length && Date.now() - started < 200_000) {
        const wish = queue.shift()!;
        await checkWish(admin, wish).catch(() => null);
        checked++;
      }
    }),
  );
  return Response.json({ due: due.length, checked });
}
