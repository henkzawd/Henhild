import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import { formatQuantity, scaleQuantity } from "@/lib/recipes/servings";

export type QuickOrder = { id: string; name: string; servings: number; ingredients: string[]; note: string | null };
export const QUICK_ORDER_COLUMNS = "id, name, servings, ingredients, note";

/** "1 banan" for 1 portion → "2 banan" for 2. Lines without an amount stay as they are. */
export function scaleLines(lines: string[], factor: number): string[] {
  if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return lines;
  return lines.map((line) => {
    const p = parseIngredientLine(line);
    if (p.quantity === null) return line;
    return `${formatQuantity(scaleQuantity(p.quantity, factor, p.unit), p.unit)} ${p.name}`.trim();
  });
}

/** Ingredient lines from a textarea: one per line, empty lines dropped. */
export function cleanLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(/^[-•*]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 40);
}
