/** The groups a recipe can be in, one or more: what it is eaten as. Stored in recipes.meals. */
export const MEALS = ["middag", "frokost", "siderett", "dessert"] as const;
export type Meal = (typeof MEALS)[number];
export const MEAL_LABELS: Record<Meal, string> = { middag: "Middag", frokost: "Frokost/lunsj", siderett: "Siderett", dessert: "Dessert" };
/** As headings over several recipes. */
export const MEAL_GROUPS: Record<Meal, string> = { middag: "Middag", frokost: "Frokost/lunsj", siderett: "Sideretter", dessert: "Dessert" };

/** What a side dish is, and what a dinner can lack. A new salad then suits every dinner that goes with salad. */
export const SIDE_KINDS = ["salat", "råkost", "grønnsaker", "potet", "ris", "brød"] as const;
export type SideKind = (typeof SIDE_KINDS)[number];
export const SIDE_LABELS: Record<SideKind, string> = { salat: "Salat", råkost: "Råkost", grønnsaker: "Varme grønnsaker", potet: "Potet", ris: "Ris", brød: "Brød" };

export const isDinner = (r: { meals?: string[] | null }) => !r.meals || r.meals.includes("middag");
/** Can stand beside a dinner. */
export const isExtra = (r: { meals?: string[] | null }) => !!r.meals && (r.meals.includes("siderett") || r.meals.includes("dessert"));

export type Side = {
  id: string;
  title: string;
  meals: string[];
  kinds: string[];
  favorite: boolean;
  /** Times it was put beside this very dinner before. */
  paired: number;
  /** Groceries it needs that the week doesn't already have. */
  extra: number;
};

/**
 * Side dishes to suggest for a dinner, best first. Only of the kinds that suit it, and not a second of a kind that is
 * chosen already. What they have had with this dinner before wins, then the kind that suits best.
 */
export function rankSides(goesWith: string[], sides: Side[], chosen: { id: string; kinds: string[] }[]): Side[] {
  const has = new Set(chosen.flatMap((c) => c.kinds));
  const taken = new Set(chosen.map((c) => c.id));
  const wanted = goesWith.filter((k) => !has.has(k));
  const place = (s: Side) => Math.min(...s.kinds.map((k) => wanted.indexOf(k)).filter((i) => i >= 0), Infinity);
  const fits = sides.filter((s) => s.meals.includes("siderett") && !taken.has(s.id) && !s.kinds.some((k) => has.has(k)) && place(s) < Infinity);
  const ranked = fits.sort(
    (a, b) => b.paired - a.paired || Number(b.favorite) - Number(a.favorite) || place(a) - place(b) || a.extra - b.extra || a.title.localeCompare(b.title, "nb"),
  );
  // One of each kind first, so the first few aren't three salads.
  const seen = new Set<string>();
  const first: Side[] = [];
  const rest: Side[] = [];
  for (const s of ranked) {
    (s.kinds.some((k) => seen.has(k)) ? rest : first).push(s);
    s.kinds.forEach((k) => seen.add(k));
  }
  return [...first, ...rest];
}

/** "Grønn salat og Hvitløksbrød" */
export const joinNames = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} og ${names[names.length - 1]}` : (names[0] ?? ""));
