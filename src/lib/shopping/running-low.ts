/**
 * "Snart tomt": works out which regular buys are probably running out, from when they were bought before.
 * Purchases come from ticked-off shopping items, from "Kjøpt" taps, and from bank visits to a shop
 * the family has said they buy something in (bread at the bakery, coffee at the roaster).
 */

export type Staple = {
  id: string;
  name: string;
  buy_where: "liste" | "butikk";
  store: string | null;
  merchant_key: string | null;
  interval_days: number | null;
  snoozed_until: string | null;
  muted: boolean;
  /** "Fast vare": goes on the list by itself when the week's menu is approved. */
  fixed?: boolean;
  quantity?: number | null;
  unit?: string | null;
};

export type Purchase = { name: string; day: string; source: string | null };
export type BankVisit = { merchantKey: string; day: string };

export type RegularItem = {
  key: string;
  name: string;
  buyWhere: "liste" | "butikk";
  store: string | null;
  stapleId: string | null;
  /** Days between buys: their own setting, or the typical gap. */
  intervalDays: number;
  /** True when the family set the interval themselves. */
  ownInterval: boolean;
  /** Null for a fixed item that hasn't been bought through the app yet. */
  lastBought: string | null;
  daysSince: number;
  /** Times bought in the last year. */
  times: number;
  due: boolean;
  snoozed: boolean;
  muted: boolean;
  onList: boolean;
  fixed: boolean;
  quantity: number | null;
  unit: string | null;
};

export const normalizeName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Dinner ingredients follow the menu, not a rhythm of their own. */
const RHYTHMLESS = new Set(["menu", "recipe"]);

/**
 * Every item bought often enough to have a rhythm, with whether it is due now.
 * An item is due when about 85 % of its usual gap has passed since it was last bought.
 */
export function regularItems(input: {
  purchases: Purchase[];
  bankVisits?: BankVisit[];
  staples: Staple[];
  onList: string[];
  today: string;
}): RegularItem[] {
  const staples = new Map(input.staples.map((s) => [normalizeName(s.name), s]));
  const onList = new Set(input.onList.map(normalizeName));
  const days = new Map<string, { name: string; days: Set<string> }>();
  const add = (key: string, name: string, day: string) => {
    const entry = days.get(key) ?? { name, days: new Set<string>() };
    entry.days.add(day);
    days.set(key, entry);
  };

  for (const p of input.purchases) {
    const key = normalizeName(p.name);
    if (!key || p.day > input.today) continue;
    if (RHYTHMLESS.has(p.source ?? "") && !staples.has(key)) continue;
    add(key, p.name.trim(), p.day);
  }
  for (const s of input.staples) {
    if (!s.merchant_key) continue;
    for (const v of input.bankVisits ?? []) if (v.merchantKey === s.merchant_key && v.day <= input.today) add(normalizeName(s.name), s.name, v.day);
  }

  const result: RegularItem[] = [];
  for (const [key, entry] of days) {
    const staple = staples.get(key) ?? null;
    const sorted = [...entry.days].sort();
    const last = sorted[sorted.length - 1];
    const gaps = sorted.slice(1).map((d, i) => daysBetween(sorted[i], d)).filter((g) => g > 0);
    const own = staple?.interval_days ?? null;
    // Found automatically: needs three separate days. One they told us about: two is enough.
    if (staple?.fixed) continue; // added below, whatever its history
    if (own === null && gaps.length < (staple ? 1 : 2)) continue;
    const intervalDays = own ?? Math.round(median(gaps));
    if (own === null && (intervalDays < 3 || intervalDays > 90)) continue;
    const daysSince = daysBetween(last, input.today);
    // Not bought for a long time: they have probably stopped, unless they told us it is a regular buy.
    if (!staple && daysSince > Math.max(3 * intervalDays, 21)) continue;
    const snoozed = !!staple?.snoozed_until && staple.snoozed_until > input.today;
    const muted = staple?.muted ?? false;
    const isOnList = onList.has(key);
    result.push({
      key,
      name: staple?.name ?? entry.name,
      buyWhere: staple?.buy_where ?? "liste",
      store: staple?.store ?? null,
      stapleId: staple?.id ?? null,
      intervalDays,
      ownInterval: own !== null,
      lastBought: last,
      daysSince,
      times: sorted.length,
      fixed: false,
      quantity: staple?.quantity ?? null,
      unit: staple?.unit ?? null,
      due: !snoozed && !muted && !isOnList && daysSince >= Math.max(1, Math.round(intervalDays * 0.85)),
      snoozed,
      muted,
      onList: isOnList,
    });
  }
  // Fixed items come on the list by themselves, so they are never "due".
  for (const staple of input.staples) {
    if (!staple.fixed) continue;
    const key = normalizeName(staple.name);
    const sorted = [...(days.get(key)?.days ?? [])].sort();
    const last = sorted[sorted.length - 1] ?? null;
    result.push({
      key,
      name: staple.name,
      buyWhere: "liste",
      store: null,
      stapleId: staple.id,
      intervalDays: staple.interval_days ?? 7,
      ownInterval: true,
      lastBought: last,
      daysSince: last ? daysBetween(last, input.today) : 0,
      times: sorted.length,
      due: false,
      snoozed: false,
      muted: false,
      onList: onList.has(key),
      fixed: true,
      quantity: staple.quantity === null || staple.quantity === undefined ? null : Number(staple.quantity),
      unit: staple.unit ?? null,
    });
  }
  return result.sort((a, b) => b.daysSince / b.intervalDays - a.daysSince / a.intervalDays || a.name.localeCompare(b.name, "nb"));
}

/** Just the ones running low now, most overdue first. */
export function runningLow(input: Parameters<typeof regularItems>[0], limit = 8) {
  return regularItems(input)
    .filter((i) => i.due)
    .slice(0, limit);
}

/** "Ikke nå": wait about a third of the usual gap (at least 2 days, at most 2 weeks). */
export function snoozeDays(intervalDays: number) {
  return Math.min(14, Math.max(2, Math.round(intervalDays / 3)));
}

/** "hver 9. dag", "hver uke", "annenhver uke", "hver måned". */
export function describeInterval(days: number) {
  if (days === 1) return "hver dag";
  if (days === 7) return "hver uke";
  if (days === 14) return "annenhver uke";
  if (days >= 28 && days <= 31) return "hver måned";
  if (days % 7 === 0 && days <= 56) return `hver ${days / 7}. uke`;
  return `hver ${days}. dag`;
}
