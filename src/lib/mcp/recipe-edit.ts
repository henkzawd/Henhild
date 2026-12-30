import { categorize } from "@/lib/shopping/categorize";
import { DEFAULT_ADULTS, DEFAULT_CHILDREN, formatQuantity, portions } from "@/lib/recipes/servings";
import { MEALS, SIDE_KINDS } from "@/lib/recipes/meals";
import type { Alternative } from "@/lib/recipes/types";
import { ToolError } from "./common";

/**
 * endre_oppskrift without the database: checks what Claude sent, works out what actually changes,
 * and formats recipes for hent_oppskrifter and endre_oppskrift.
 */

export const RECIPE_COLUMNS =
  "id, title, description, total_minutes, active_minutes, difficulty, tags, priority, favorite, one_off, based_on, base_servings, servings_adults, servings_children, steps, source_url, source_name, archived, meals, side_kinds, goes_with";
export const INGREDIENT_COLUMNS = "recipe_id, position, name, quantity, unit, category, optional, note, alternatives";

export type RecipeRow = {
  id: string;
  title: string;
  description: string | null;
  total_minutes: number | null;
  active_minutes: number | null;
  difficulty: string | null;
  tags: string[];
  priority: string;
  favorite?: boolean;
  one_off?: boolean;
  based_on?: string | null;
  base_servings: number | string;
  servings_adults: number | null;
  servings_children: number | null;
  steps: string[];
  source_url: string | null;
  source_name: string | null;
  meals?: string[];
  side_kinds?: string[];
  goes_with?: string[] | null;
};

export type IngredientRow = {
  name: string;
  quantity: number | string | null;
  unit: string | null;
  category: string;
  optional: boolean;
  note: string | null;
  alternatives: Alternative[];
};

export type VersionInfo = { created_at: string; author: string; change_note: string | null } | null;

export type RecipeEdit = {
  /** Column name → new value, only for what actually changes. */
  changes: Record<string, unknown>;
  /** The full new ingredient list, or null when ingredients stay as they are. */
  ingredients: IngredientRow[] | null;
  /** Norwegian labels of what changed, e.g. ["tittel", "ingredienser"]. */
  changed: string[];
  note: string;
  summary: string;
};

const has = (args: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined;
const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
const capitalize = (s: string) => s.charAt(0).toLocaleUpperCase("nb-NO") + s.slice(1);
const num = (v: number | string | null) => (v === null ? null : Number(v));

/** Text or null; an empty string counts as null. */
function optionalText(v: unknown, field: string): string | null {
  if (v === null) return null;
  if (typeof v !== "string") throw new ToolError(`${field} må være tekst eller null.`);
  return v.trim() || null;
}

function minutes(v: unknown, field: string): number | null {
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new ToolError(`${field} må være et antall minutter (0 eller mer) eller null.`);
  return Math.round(v);
}

function amount(v: unknown, name: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new ToolError(`mengde for «${name}» må være et tall eller null.`);
  if (n < 0) throw new ToolError(`mengde for «${name}» kan ikke være negativ.`);
  return n;
}

/** Portions as adults + children. Older recipes only stored the total (child = 0.5), so it is derived from that. */
export function servingsOf(r: Pick<RecipeRow, "base_servings" | "servings_adults" | "servings_children">) {
  const base = Number(r.base_servings);
  if (r.servings_adults !== null && r.servings_children !== null && portions(r.servings_adults, r.servings_children) === base) {
    return { voksne: r.servings_adults, barn: r.servings_children };
  }
  const whole = Math.floor(base);
  return { voksne: whole, barn: Math.round((base - whole) * 2) };
}

function parseIngredients(v: unknown, current: IngredientRow[]): IngredientRow[] {
  if (!Array.isArray(v)) throw new ToolError("ingredienser må være en liste.");
  if (!v.length) throw new ToolError("Ingredienslisten kan ikke være tom.");
  if (v.length > 80) throw new ToolError("For mange ingredienser (maks 80).");
  const before = new Map<string, IngredientRow>();
  for (const i of current) if (!before.has(key(i.name))) before.set(key(i.name), i);

  return v.map((raw, n) => {
    if (!raw || typeof raw !== "object") throw new ToolError(`Ingrediens nr. ${n + 1} må være et objekt med navn.`);
    const i = raw as Record<string, unknown>;
    const name = typeof i.navn === "string" ? i.navn.trim() : "";
    if (!name) throw new ToolError(`Ingrediens nr. ${n + 1} mangler navn.`);
    if (i.valgfri !== undefined && i.valgfri !== null && typeof i.valgfri !== "boolean") {
      throw new ToolError(`valgfri for «${name}» må være true eller false.`);
    }
    const unit = i.enhet === undefined ? null : optionalText(i.enhet, `enhet for «${name}»`);
    const note = i.merknad === undefined ? null : optionalText(i.merknad, `merknad for «${name}»`);
    // Same item as before: keep its store section and alternatives (the shopping list uses them).
    const old = before.get(key(name));
    return {
      name: capitalize(name),
      quantity: amount(i.mengde, name),
      unit,
      category: old?.category ?? categorize(name),
      optional: i.valgfri === true,
      note,
      alternatives: old?.alternatives ?? [],
    };
  });
}

function parseSteps(v: unknown): string[] {
  if (!Array.isArray(v)) throw new ToolError("fremgangsmate må være en liste med steg.");
  const steps = v
    .map((s) => {
      if (typeof s !== "string") throw new ToolError("Hvert steg i fremgangsmate må være tekst.");
      // The app numbers the steps itself.
      return s.replace(/^\s*(?:steg\s*)?\d+\s*[.):-]\s*/i, "").trim();
    })
    .filter(Boolean);
  if (!steps.length) throw new ToolError("fremgangsmate kan ikke være tom.");
  return steps;
}

function describeIngredientChanges(before: IngredientRow[], after: IngredientRow[]) {
  const old = new Map(before.map((i) => [key(i.name), i]));
  const now = new Map(after.map((i) => [key(i.name), i]));
  const added = after.filter((i) => !old.has(key(i.name))).map((i) => i.name);
  const removed = before.filter((i) => !now.has(key(i.name))).map((i) => i.name);
  const amounts = after
    .filter((i) => {
      const o = old.get(key(i.name));
      return o && (num(o.quantity) !== i.quantity || (o.unit ?? null) !== i.unit || o.optional !== i.optional || (o.note ?? null) !== i.note);
    })
    .map((i) => i.name);
  const parts = [
    added.length && `lagt til ${added.join(", ")}`,
    removed.length && `fjernet ${removed.join(", ")}`,
    amounts.length && `endret ${amounts.join(", ")}`,
  ].filter(Boolean);
  // Compared line by line, since the same item can be in the list twice (butter for frying and for the sauce).
  const lines = (list: IngredientRow[]) => JSON.stringify(list.map((i) => [capitalize(i.name.trim()), num(i.quantity), i.unit || null, i.optional, i.note || null]));
  const reordered = before.map((i) => key(i.name)).sort().join("|") === after.map((i) => key(i.name)).sort().join("|");
  return {
    changed: lines(before) !== lines(after),
    text: parts.length ? `ingredienser (${parts.join("; ")})` : reordered ? "ingredienser (ny rekkefølge)" : "ingredienser",
  };
}

/** Checks the arguments for endre_oppskrift against the recipe as it is now. Throws ToolError with a message for Claude. */
export function planRecipeEdit(args: Record<string, unknown>, recipe: RecipeRow, current: IngredientRow[]): RecipeEdit {
  const changes: Record<string, unknown> = {};
  const changed: string[] = [];
  const details: string[] = [];
  const set = (column: string, value: unknown, label: string, same: boolean) => {
    if (same) return;
    changes[column] = value;
    changed.push(label);
    details.push(label);
  };

  if (has(args, "tittel")) {
    const title = typeof args.tittel === "string" ? args.tittel.trim() : "";
    if (!title) throw new ToolError("tittel kan ikke være tom.");
    set("title", title, "tittel", title === recipe.title);
  }
  if (has(args, "beskrivelse")) {
    const d = optionalText(args.beskrivelse, "beskrivelse");
    set("description", d, "beskrivelse", d === recipe.description);
  }

  const total = has(args, "total_min") ? minutes(args.total_min, "total_min") : recipe.total_minutes;
  const active = has(args, "aktiv_min") ? minutes(args.aktiv_min, "aktiv_min") : recipe.active_minutes;
  if (total !== null && active !== null && active > total) {
    throw new ToolError(`aktiv_min (${active}) kan ikke være mer enn total_min (${total}).`);
  }
  if (has(args, "total_min")) set("total_minutes", total, "total tid", total === recipe.total_minutes);
  if (has(args, "aktiv_min")) set("active_minutes", active, "aktiv tid", active === recipe.active_minutes);

  if (has(args, "vanskelighet")) {
    const d = args.vanskelighet;
    if (d !== null && !["enkel", "middels", "krevende"].includes(d as string)) throw new ToolError("vanskelighet må være enkel, middels, krevende eller null.");
    set("difficulty", d, "vanskelighetsgrad", d === recipe.difficulty);
  }

  const list = (field: string, column: "meals" | "side_kinds" | "goes_with", allowed: readonly string[], label: string) => {
    if (!has(args, field)) return;
    const value = args[field];
    if (!Array.isArray(value) || value.some((x) => !allowed.includes(x as string))) throw new ToolError(`${field} må være en liste med noen av: ${allowed.join(", ")}.`);
    const next = [...new Set(value as string[])];
    if (column === "meals" && !next.length) throw new ToolError("grupper må ha minst én gruppe.");
    // "Nothing goes with it" is an answer; not looked at yet is not.
    const now = recipe[column] ?? (column === "goes_with" ? null : column === "meals" ? ["middag"] : []);
    set(column, next, label, next.join() === now?.join());
  };
  list("grupper", "meals", MEALS, "grupper");
  list("tilbehor_type", "side_kinds", SIDE_KINDS, "type siderett");
  list("passer_med", "goes_with", SIDE_KINDS, "hva som passer til");

  if (has(args, "porsjoner")) {
    const p = args.porsjoner;
    if (!p || typeof p !== "object") throw new ToolError("porsjoner må være { voksne, barn }.");
    const { voksne, barn } = p as Record<string, unknown>;
    const count = (v: unknown, fallback: number, field: string) => {
      if (v === undefined || v === null) return fallback;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new ToolError(`porsjoner.${field} må være et helt tall (0 eller mer).`);
      return v;
    };
    const adults = count(voksne, DEFAULT_ADULTS, "voksne");
    const children = count(barn, DEFAULT_CHILDREN, "barn");
    if (adults + children === 0) throw new ToolError("porsjoner må gjelde minst én person.");
    const now = servingsOf(recipe);
    const same = now.voksne === adults && now.barn === children && recipe.servings_adults !== null;
    if (!same) {
      changes.base_servings = portions(adults, children);
      changes.servings_adults = adults;
      changes.servings_children = children;
      if (now.voksne !== adults || now.barn !== children) {
        changed.push("porsjoner");
        details.push(`porsjoner (${adults} voksne + ${children} barn)`);
      }
    }
  }

  let ingredients: IngredientRow[] | null = null;
  if (has(args, "ingredienser")) {
    const next = parseIngredients(args.ingredienser, current);
    const diff = describeIngredientChanges(current, next);
    if (diff.changed) {
      ingredients = next;
      changed.push("ingredienser");
      details.push(diff.text);
    }
  }

  if (has(args, "fremgangsmate")) {
    const steps = parseSteps(args.fremgangsmate);
    set("steps", steps, "fremgangsmåte", steps.join("\n") === (recipe.steps ?? []).join("\n"));
  }
  if (has(args, "kilde_url")) {
    const url = optionalText(args.kilde_url, "kilde_url");
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw new ToolError("kilde_url må være en lenke som starter med https://");
    set("source_url", url, "kilde-lenke", url === recipe.source_url);
  }
  if (has(args, "kilde_navn")) {
    const name = optionalText(args.kilde_navn, "kilde_navn");
    set("source_name", name, "kildenavn", name === recipe.source_name);
  }

  const sent = ["tittel", "beskrivelse", "total_min", "aktiv_min", "vanskelighet", "grupper", "tilbehor_type", "passer_med", "porsjoner", "ingredienser", "fremgangsmate", "kilde_url", "kilde_navn"];
  if (!sent.some((k) => has(args, k))) throw new ToolError("Ingenting å endre: send med minst ett felt i tillegg til id.");

  const givenNote = typeof args.endringsnotat === "string" ? args.endringsnotat.trim().slice(0, 500) : "";
  const note = givenNote || (changed.length ? `Endret ${changed.join(", ")}.` : "");
  const finalIngredients = ingredients ?? current;
  const finalSteps = (changes.steps as string[] | undefined) ?? recipe.steps ?? [];
  const title = (changes.title as string | undefined) ?? recipe.title;
  const summary = changed.length
    ? `«${title}» er lagret med ${finalIngredients.length} ingredienser og ${finalSteps.length} steg. Endret: ${details.join(", ")}.`
    : `Ingen endringer: «${title}» var allerede slik.`;
  return { changes, ingredients, changed, note, summary };
}

/** The ingredient as Claude sees it. In the list view only what the menu needs; with details also the note. */
function ingredientOut(i: IngredientRow, full: boolean) {
  const quantity = num(i.quantity);
  return {
    navn: i.name,
    mengde: quantity,
    enhet: i.unit,
    valgfri: i.optional,
    ...(full ? { merknad: i.note, tekst: `${i.name}${quantity !== null || i.unit ? ` – ${formatQuantity(quantity, i.unit)}` : ""}` } : {}),
  };
}

type Stats = { avg_rating: number | null; times_cooked: number; last_cooked_on: string | null } | undefined;

/** A recipe for hent_oppskrifter (list) and, with full, for one recipe or the answer from endre_oppskrift. */
export function recipeOut(r: RecipeRow, ingredients: IngredientRow[], stats: Stats, full: boolean, last: VersionInfo = null) {
  return {
    id: r.id,
    tittel: r.title,
    beskrivelse: r.description,
    total_min: r.total_minutes,
    aktiv_min: r.active_minutes,
    vanskelighet: r.difficulty,
    merkelapper: r.tags,
    grupper: r.meals ?? ["middag"],
    prioritert_neste_uke: r.priority === "next_week",
    favoritt: r.favorite === true,
    karakter: stats?.avg_rating ?? null,
    laget_antall: stats?.times_cooked ?? 0,
    sist_laget: stats?.last_cooked_on ?? null,
    porsjoner: servingsOf(r),
    kilde_navn: r.source_name,
    kilde_url: r.source_url,
    ingredienser: ingredients.map((i) => ingredientOut(i, full)),
    ...(full
      ? {
          tilbehor_type: r.side_kinds ?? [],
          passer_med: r.goes_with ?? null,
          fremgangsmate: r.steps ?? [],
          sist_endret: last ? { tid: last.created_at, av: last.author, notat: last.change_note } : null,
        }
      : { antall_steg: (r.steps ?? []).length }),
  };
}
