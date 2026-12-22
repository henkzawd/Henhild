import { toBase } from "./prices";
import { normalizeName } from "./running-low";

/** A fixed item ("Fast vare"): goes on the list by itself when the week's menu is approved. */
export type FixedStaple = { name: string; quantity: number | null; unit: string | null; interval_days: number | null };

export const FIXED_RHYTHMS = [
  { days: 7, label: "Hver uke" },
  { days: 14, label: "Annenhver uke" },
  { days: 30, label: "Hver måned" },
] as const;

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Weekly things always come along. The rest when the interval is (nearly) up since they were last bought:
 * three days' slack, because the order isn't placed at the same time every week.
 */
export function fixedIsDue(staple: Pick<FixedStaple, "interval_days">, lastBought: string | null, today: string) {
  const interval = staple.interval_days ?? 7;
  if (interval <= 7 || !lastBought) return true;
  return daysBetween(lastBought, today) >= interval - 3;
}

type Line = { name: string; quantity: number | null; unit: string | null; note: string | null };

const FACTOR: Record<string, number> = { g: 1, hg: 100, kg: 1000, ml: 1, cl: 10, dl: 100, l: 1000 };
const tidy = (n: number) => Math.round(n * 100) / 100;

/**
 * The same thing is needed for a dinner and as a fixed item: one line with enough for both.
 * "3 dl melk" for the menu + "2 l melk" every week → "2,5 l melk".
 */
export function mergeFixed<T extends Line>(line: T, fixed: Pick<FixedStaple, "quantity" | "unit">): T {
  const own = "fast vare";
  const note = line.note ? `${line.note} + ${own}` : "Fast vare";
  if (fixed.quantity === null) return { ...line, note };
  if (line.quantity === null) return { ...line, quantity: fixed.quantity, unit: fixed.unit, note };
  const a = toBase(line.quantity, line.unit);
  const b = toBase(fixed.quantity, fixed.unit);
  if (a.base !== b.base) {
    // "4 stk egg" and "1 pk egg" can't be added up: keep the fixed amount and say what the dinner needs too.
    const menu = `${tidy(line.quantity).toLocaleString("nb-NO")} ${line.unit ?? "stk"}`;
    return { ...line, quantity: fixed.quantity, unit: fixed.unit, note: `Fast vare. I tillegg ${menu} ${(line.note ?? "til middagene").replace(/^Til/, "til")}` };
  }
  const unit = fixed.unit ?? line.unit;
  const u = (unit ?? "stk").toLowerCase();
  const sum = (a.amount! + b.amount!) / (FACTOR[u] ?? (u === "ss" ? 15 : u === "ts" ? 5 : 1));
  const step = u === "g" || u === "ml" ? 50 : u === "l" || u === "kg" ? 0.5 : 1;
  return { ...line, quantity: tidy(Math.ceil(tidy(sum) / step) * step), unit, note };
}

/** Puts fixed items into a menu's list: raises a line that is already there, or adds a new one. */
export function withFixed<T extends Line & { optional: boolean }, F extends FixedStaple>(
  drafts: T[],
  fixed: F[],
  make: (f: F) => T,
): (T & { fixed: boolean })[] {
  const lines = drafts.map((d) => ({ ...d, fixed: false }));
  for (const f of fixed) {
    const i = lines.findIndex((l) => !l.optional && normalizeName(l.name) === normalizeName(f.name));
    if (i >= 0) lines[i] = { ...mergeFixed(lines[i], f), fixed: true };
    else lines.push({ ...make(f), fixed: true });
  }
  return lines;
}
