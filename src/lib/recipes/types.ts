/** Tag on popular recipes picked from Oda; shown as a badge and a filter in the recipe list. */
export const ODA_FAVORITE_TAG = "oda-favoritt";

export type Alternative = { name: string; quantity?: number | null; unit?: string | null; note?: string | null };

export type Ingredient = {
  id: string;
  position: number;
  name: string;
  quantity: number | null;
  unit: string | null;
  category: string;
  optional: boolean;
  note: string | null;
  alternatives: Alternative[];
};

export type Recipe = {
  id: string;
  title: string;
  description: string | null;
  source_url: string | null;
  source_name: string | null;
  image_url: string | null;
  base_servings: number;
  total_minutes: number | null;
  active_minutes: number | null;
  difficulty: "enkel" | "middels" | "krevende" | null;
  tags: string[];
  steps: string[];
  priority: "none" | "next_week";
  favorite: boolean;
  /** Changed for one evening only; not among the family's recipes. */
  one_off: boolean;
  based_on: string | null;
  /** The groups it is in, see lib/recipes/meals. */
  meals: string[];
  side_kinds: string[];
  goes_with: string[] | null;
};

export type RecipeStats = {
  recipe_id: string;
  times_cooked: number;
  avg_rating: number | null;
  last_cooked_on: string | null;
};
