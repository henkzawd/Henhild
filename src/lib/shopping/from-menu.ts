import type { Alternative } from "@/lib/recipes/types";
import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import { portions, scaleQuantity } from "@/lib/recipes/servings";
import { categorize } from "./categorize";
import { itemKey } from "./parse-input";

export type MenuIngredient = {
  id: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  category: string;
  optional: boolean;
  note: string | null;
  alternatives: Alternative[];
};

export type MenuEntryInput = {
  recipeTitle: string;
  baseServings: number;
  adults: number;
  children: number;
  /** Extra portions of a big batch, on top of tonight's. */
  extraPortions?: number;
  includeOptional: boolean;
  chosenAlternatives: Record<string, number>;
  ingredients: MenuIngredient[];
  /** Dinners without a recipe: what to buy, amount first ("1 pk fiskegrateng"). */
  items?: string[];
};

export type ShoppingDraft = {
  name: string;
  quantity: number | null;
  unit: string | null;
  category: string;
  optional: boolean;
  alternatives: string | null;
  note: string | null;
};

// Things almost every kitchen has; they go under "Kan droppes" instead of the main list.
const PANTRY = ["salt", "pepper", "vann", "olje", "olivenolje", "rapsolje", "smør til steking"];

/**
 * Builds one merged shopping list from a week's dinners:
 * scales each recipe to the planned portions, applies chosen alternatives, adds up
 * the same ingredient across days, and puts optional and pantry items in "Kan droppes".
 */
export function buildShoppingFromMenu(entries: MenuEntryInput[]): ShoppingDraft[] {
  const merged = new Map<string, ShoppingDraft & { recipes: Set<string> }>();

  for (const entry of entries) {
    const factor = entry.baseServings > 0 ? (portions(entry.adults, entry.children) + (entry.extraPortions ?? 0)) / entry.baseServings : 1;
    const plain = (entry.items ?? []).map((line, i): MenuIngredient => {
      const p = parseIngredientLine(line);
      return { id: `plain-${i}`, ...p, category: categorize(p.name), optional: false, note: null, alternatives: [] };
    });
    for (const ing of [...entry.ingredients, ...plain]) {
      const altIndex = entry.chosenAlternatives[ing.id];
      const alt = altIndex !== undefined && altIndex >= 0 ? ing.alternatives[altIndex] : undefined;
      const name = alt?.name ?? ing.name;
      const unit = alt ? (alt.unit ?? null) : ing.unit;
      const baseQty = alt ? (alt.quantity ?? null) : ing.quantity;
      // Plain lines are already for the people who eat; only recipes are scaled.
      const quantity = plain.includes(ing) ? baseQty : scaleQuantity(baseQty, factor, unit);
      const pantry = PANTRY.includes(name.trim().toLowerCase());
      const optional = (ing.optional && !entry.includeOptional) || pantry;
      const otherNames = [ing, ...ing.alternatives].map((a) => a.name).filter((n) => n !== name);
      const key = itemKey(name, unit) + (optional ? "|opt" : "");
      const existing = merged.get(key);
      if (existing) {
        if (quantity !== null) existing.quantity = (existing.quantity ?? 0) + quantity;
        existing.recipes.add(entry.recipeTitle);
      } else {
        merged.set(key, {
          name,
          quantity,
          unit,
          category: ing.category,
          optional,
          alternatives: otherNames.length ? `eller ${otherNames.join(", ")}` : null,
          note: null,
          recipes: new Set([entry.recipeTitle]),
        });
      }
    }
  }

  return [...merged.values()].map(({ recipes, ...item }) => ({
    ...item,
    quantity: item.quantity === null ? null : Math.round(item.quantity * 100) / 100,
    note: `Til ${[...recipes].join(", ")}`,
  }));
}
