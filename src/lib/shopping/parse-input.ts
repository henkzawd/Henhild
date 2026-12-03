import { parseIngredientLine } from "@/lib/recipes/parse-ingredient";
import { categorize } from "./categorize";

export type QuickItem = { name: string; quantity: number | null; unit: string | null; category: string };

/**
 * Turns what someone types in the quick-add field into items.
 * "melk, 2 brød og 500 g kjøttdeig" → three items. Also understands "egg x12" and "bananer 6".
 */
export function parseQuickInput(text: string): QuickItem[] {
  return text
    .split(/,|;|\n|\s+og\s+/i)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parseOne)
    .filter((item): item is QuickItem => item !== null);
}

function parseOne(part: string): QuickItem | null {
  let text = part.replace(/\s+/g, " ").trim();
  let trailing: number | null = null;
  // "egg x12", "egg 12x", "bananer 6", "bananer 6 stk"
  const tail = text.match(/^(.*\D)\s+(?:x\s?(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s?(?:x|stk)?)$/i);
  if (tail && !/^\d/.test(text)) {
    trailing = Number((tail[2] ?? tail[3]).replace(",", "."));
    text = tail[1].trim();
  }
  const parsed = parseIngredientLine(text);
  const name = parsed.name.trim();
  if (!name || /^\d+$/.test(name)) return null;
  const quantity = parsed.quantity ?? trailing;
  return { name, quantity, unit: parsed.unit, category: categorize(name) };
}

/** Lowercased name used to recognise the same item ("Melk" = "melk "). */
export function itemKey(name: string, unit?: string | null) {
  return `${name.trim().toLowerCase()}|${(unit ?? "").toLowerCase()}`;
}

/** Oda has no public API for orders, so we link to a search for the item instead. */
export function odaSearchUrl(name: string) {
  return `https://oda.com/no/search/products/?q=${encodeURIComponent(name)}`;
}
