import { portions } from "@/lib/recipes/servings";

export type ExtraUse = "middag" | "matpakke" | "fryser";
export const EXTRA_USES: ExtraUse[] = ["middag", "matpakke", "fryser"];

/** Dishes that are as good, or better, made in a big batch and eaten again. Fish is best the same day. */
const BATCH = /lasagne|gryte|suppe|chili|helstekt|bolognese|kjøttsaus|gulasj|lapskaus|fårikål|curry|karri|tikka|butter chicken|\bdal\b|stew|ragu|pulled|form\b|gratin|moussaka|kjøttkaker|kjøttboller|tomatsaus|langtids/i;
export const isBatchFriendly = (title: string, tags: string[] = []) =>
  !/fisk|laks|torsk|reker|sei\b/i.test(title) &&
  !tags.some((t) => /^(fisk|skalldyr)$/i.test(t)) &&
  (BATCH.test(title) || tags.some((t) => /^(storkok|gryte|suppe)$/i.test(t)));

/** How many family meals a big batch gives: the evening itself plus the rest, to the nearest half. */
export function mealsFrom(adults: number, children: number, extraPortions: number) {
  const table = portions(adults, children);
  if (!(extraPortions > 0) || table <= 0) return 1;
  return Math.max(1, Math.round((1 + extraPortions / table) * 2) / 2);
}

/** "resten til onsdag", "resten til matpakke", "resten i fryseren". */
export function describeRest(use: ExtraUse | null, weekday?: string | null) {
  if (use === "matpakke") return "resten til matpakke";
  if (use === "fryser") return "resten i fryseren";
  return weekday ? `resten til ${weekday.toLowerCase()}` : "resten til en annen middag";
}

/** "Lasagne fra mandag". */
export const leftoverTitle = (dish: string, weekday: string) => `${dish} fra ${weekday.toLowerCase()}`;

/**
 * Easy dinners for evenings when one parent is away: mostly ready-made, with what must be bought for one adult
 * and one child. They aren't recipes, so the shopping list gets its lines from here.
 */
export const SIMPLE_DINNERS: { title: string; match: RegExp; items: string[] }[] = [
  { title: "Fiskegrateng (ferdig) og råkost", match: /fiskegrateng/i, items: ["1 pk fiskegrateng", "3 stk gulrot"] },
  { title: "Fiskepinner og potetmos", match: /fiskepinne/i, items: ["1 pk fiskepinner", "1 pk potetmos", "3 stk gulrot"] },
  { title: "Fiskekaker (ferdige) og poteter", match: /fiskekake/i, items: ["1 pk fiskekaker", "400 g poteter", "3 stk gulrot"] },
  { title: "Tomatsuppe med makaroni og egg", match: /tomatsuppe/i, items: ["1 pk tomatsuppe", "1 pk makaroni", "4 stk egg"] },
  { title: "Ferdigpizza og gulrotstaver", match: /ferdigpizza|frossenpizza|grandiosa/i, items: ["1 stk ferdigpizza", "3 stk gulrot"] },
];

/** What to buy for a dinner written as plain text, when we recognise it ("fiskepinner"). */
export function itemsForSimple(title: string): string[] {
  if (/^rester|fryseren/i.test(title)) return [];
  return SIMPLE_DINNERS.find((d) => d.match.test(title))?.items ?? [];
}
