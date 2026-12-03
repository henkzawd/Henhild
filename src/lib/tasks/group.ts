import { addDays, formatDay } from "@/lib/dates";
import { osloParts } from "./recurrence";

export type Bucket = "overdue" | "today" | "week" | "later" | "nodate";

export const BUCKET_LABELS: Record<Bucket, string> = {
  overdue: "Forfalt",
  today: "I dag",
  week: "Neste 7 dager",
  later: "Senere",
  nodate: "Når det passer",
};

const z = (n: number) => String(n).padStart(2, "0");

export function osloDate(iso: string) {
  const p = osloParts(new Date(iso));
  return `${p.year}-${z(p.month)}-${z(p.day)}`;
}

export function bucketOf(effectiveDue: string | null, today: string): Bucket {
  if (!effectiveDue) return "nodate";
  const d = osloDate(effectiveDue);
  if (d < today) return "overdue";
  if (d === today) return "today";
  if (d <= addDays(today, 7)) return "week";
  return "later";
}

/** "i dag 18:00", "i morgen 08:00", "tor. 18. des." */
export function describeDue(iso: string, today: string) {
  const p = osloParts(new Date(iso));
  const date = osloDate(iso);
  const time = `${z(p.hour)}:${z(p.minute)}`;
  if (date === today) return `i dag ${time}`;
  if (date === addDays(today, 1)) return `i morgen ${time}`;
  if (date === addDays(today, -1)) return `i går`;
  return formatDay(date, { weekday: "short", day: "numeric", month: "short" });
}
