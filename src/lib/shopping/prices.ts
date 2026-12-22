import { normalizeName } from "./running-low";

/**
 * What the shopping list costs, from remembered pack prices. Shared by the phone and the server, so the sum
 * follows the list at once without asking anyone.
 */
export type ItemPrice = {
  item_key: string;
  /** How the amount is measured: "g", "ml", "stk", "boks" …, or "" when the list has no amount. */
  unit_base: string;
  product: string | null;
  /** Null when no price could be found. */
  pack_price: number | null;
  pack_amount: number | null;
  source: "oda" | "anslag";
  updated_at: string;
};
export type PriceLine = { name: string; quantity: number | null; unit: string | null };

export const ITEM_PRICE_COLUMNS = "item_key, unit_base, product, pack_price, pack_amount, source, updated_at";

const TO_BASE: Record<string, [string, number]> = {
  g: ["g", 1], hg: ["g", 100], kg: ["g", 1000],
  ml: ["ml", 1], cl: ["ml", 10], dl: ["ml", 100], l: ["ml", 1000],
  ts: ["ml", 5], ss: ["ml", 15], krm: ["ml", 1], klype: ["ml", 0.5],
};
/** Units that already mean "one pack in the shop". */
const PACKS = new Set(["pk", "pakke", "boks", "pose", "beger", "glass", "tube", "flaske", "kartong", "potte"]);

/** "3 dl" → 300 ml, "2 kg" → 2000 g, "2 stk" → 2 stk, no amount → "". */
export function toBase(quantity: number | null, unit: string | null): { base: string; amount: number | null } {
  if (quantity === null || !(quantity > 0)) return { base: "", amount: null };
  const u = (unit ?? "").trim().toLowerCase();
  const known = TO_BASE[u];
  if (known) return { base: known[0], amount: quantity * known[1] };
  return { base: u || "stk", amount: quantity };
}

export type PriceBook = Map<string, ItemPrice[]>;

export function priceBook(prices: ItemPrice[]): PriceBook {
  const book: PriceBook = new Map();
  for (const p of prices) book.set(p.item_key, [...(book.get(p.item_key) ?? []), p]);
  return book;
}

type Found = { row: ItemPrice; packs: number };

function lookup(line: PriceLine, book: PriceBook): Found | "ukjent" | null {
  const rows = book.get(normalizeName(line.name)) ?? [];
  const { base, amount } = toBase(line.quantity, line.unit);
  const exact = rows.find((r) => r.unit_base === base);
  if (exact) {
    if (exact.pack_price === null) return "ukjent";
    return { row: exact, packs: amount !== null && exact.pack_amount ? amount / exact.pack_amount : 1 };
  }
  // Same thing measured another way: only safe when the list itself counts packs, or has no amount.
  const priced = rows.find((r) => r.source === "oda" && r.pack_price !== null) ?? rows.find((r) => r.pack_price !== null);
  if (!priced) return null;
  if (amount === null) return { row: priced, packs: 1 };
  if (PACKS.has(base)) return { row: priced, packs: amount };
  return null;
}

/** Whole packs, as in the shop. A little over (5 %) doesn't mean one more pack. */
const wholePacks = (packs: number) => Math.max(1, Math.ceil(packs - 0.05));

/** Kroner for a line on the list, or null when we don't know the price. */
export function lineCost(line: PriceLine, book: PriceBook): number | null {
  const hit = lookup(line, book);
  return hit && hit !== "ukjent" ? wholePacks(hit.packs) * hit.row.pack_price! : null;
}

/** Kroner for just the amount used (a dinner uses 3 dl of the litre). */
export function usedCost(line: PriceLine, book: PriceBook): number | null {
  const hit = lookup(line, book);
  if (!hit || hit === "ukjent") return null;
  return (line.quantity === null ? 1 : hit.packs) * hit.row.pack_price!;
}

/** Lines nobody has tried to price yet. (One that was tried without luck is left alone.) */
export function unpriced<T extends PriceLine>(lines: T[], book: PriceBook): T[] {
  const seen = new Set<string>();
  return lines.filter((l) => {
    const key = `${normalizeName(l.name)}|${toBase(l.quantity, l.unit).base}`;
    if (seen.has(key) || lookup(l, book) !== null) return false;
    seen.add(key);
    return true;
  });
}

export function listCost(lines: PriceLine[], book: PriceBook) {
  let total = 0;
  let missing = 0;
  for (const l of lines) {
    const cost = lineCost(l, book);
    if (cost === null) missing += 1;
    else total += cost;
  }
  return { total: Math.round(total), missing };
}

/** The sum as shown: to the nearest ten, since it is an estimate. */
export const roundTen = (n: number) => Math.round(n / 10) * 10;
export const kroner = (n: number) => `${Math.round(n).toLocaleString("nb-NO")} kr`;
/** A month's goal from the week's: 2 000 kr a week ≈ 8 700 kr. */
export const monthGoal = (weekGoal: number) => Math.round((weekGoal * 52) / 12 / 100) * 100;
