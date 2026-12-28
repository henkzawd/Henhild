import { normalizeName } from "@/lib/shopping/running-low";

/** Things every kitchen has: they neither count as shared nor as something to buy. */
const PANTRY = /^(salt|flaksalt|vann|((hel|kvernet|sort|svart|hvit) )*pepper|(oliven|raps|solsikke|mat)?olje( til .+)?|smør til steking)$/;

/** Two names for the same thing in the shop. */
const SAME: Record<string, string> = { "kjøttdeig av storfe": "kjøttdeig" };
const keyOf = (name: string) => SAME[normalizeName(name)] ?? normalizeName(name);

/** Key → name as written, without what every kitchen has. */
export function groceries(names: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of names) if (!PANTRY.test(normalizeName(n)) && !out.has(keyOf(n))) out.set(keyOf(n), n.trim());
  return out;
}

/** What kind of food it is, when another dinner of the same kind is worth pointing out. */
const KIND = ["fisk", "skalldyr", "kylling", "kjøttdeig", "svin", "lam"];
export const kindOf = (tags: string[]) => KIND.find((k) => tags.includes(k)) ?? null;

export type Dish = {
  id: string;
  title: string;
  tags: string[];
  minutes: number | null;
  activeMinutes: number | null;
  favorite: boolean;
  rating: number | null;
  prioritized: boolean;
  ingredients: string[];
};

export type RankedDish = Dish & {
  /** Groceries it uses, and how many of them the week's other dinners need anyway. */
  total: number;
  shared: number;
  /** What must be bought in addition. */
  extra: string[];
  score: number;
};

/** The heart and the stars, in the same scale as groceries: a favourite is worth a couple of extra things to buy. */
function liking(d: Dish) {
  const stars = d.rating === null ? 0 : d.rating >= 3 ? d.rating - 3 : (d.rating - 3) * 2;
  return Math.min(3, stars + (d.favorite ? 2.5 : 0));
}

/**
 * Dinners for one day when the rest of the week stays. Everything that is bought anyway counts up and everything new
 * counts down, so dishes sharing a lot and dishes needing little extra both come high. Between dishes that are about
 * equal, the ones the family likes best come first.
 */
export function rankDishes(dishes: Dish[], bought: string[], date: string): RankedDish[] {
  const have = groceries(bought);
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  const weekend = day === 0 || day === 6;
  return dishes
    .map((d) => {
      const needs = groceries(d.ingredients);
      const extra = [...needs].filter(([key]) => !have.has(key)).map(([, name]) => name);
      const shared = needs.size - extra.length;
      const slow = !weekend && (d.activeMinutes ?? d.minutes ?? 30) > 35;
      const score =
        (have.size ? shared - extra.length : 0) + liking(d) + (d.prioritized ? 2 : 0) - (slow ? 2 : 0) + (day === 5 && d.tags.includes("fredag") ? 1 : 0);
      return { ...d, total: needs.size, shared, extra, score };
    })
    .sort((a, b) => b.score - a.score || liking(b) - liking(a) || a.title.localeCompare(b.title, "nb"));
}
