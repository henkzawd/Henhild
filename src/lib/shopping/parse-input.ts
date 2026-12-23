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

/** The same thing named several times becomes one line with the amounts added up. */
export function mergeItems(items: QuickItem[]): QuickItem[] {
  const merged = new Map<string, QuickItem>();
  for (const item of items) {
    const key = itemKey(item.name, item.unit);
    const before = merged.get(key);
    if (!before) merged.set(key, { ...item });
    else if (item.quantity !== null) before.quantity = (before.quantity ?? 0) + item.quantity;
  }
  return [...merged.values()];
}

/** Oda has no public API for orders, so we link to a search for the item instead. */
export function odaSearchUrl(name: string) {
  return `https://oda.com/no/search/products/?q=${encodeURIComponent(name)}`;
}

/**
 * Whether the text is a message rather than a list of items, e.g. "Trenger grønn smoothie til helgen. Spinat, eple,
 * stor mengde". Such text is sent to Claude instead of being split at every comma.
 */
export function looksLikeSentence(text: string) {
  const t = text.trim();
  if (/^(trenger|vi|jeg|lag|lage|minn|husk|fjern|slett|bytt|flytt|hva|hvor|hvilke|kan|skal|til|må|legg)\b/i.test(t)) return true;
  // A full stop, question mark or colon in the middle ("… til helgen. Spinat"), not a decimal ("1.5 l").
  if (/[a-zæøå][.!?:]\s+\S/i.test(t)) return true;
  return t.split(/,|;|\n|\s+og\s+/i).some((part) => part.trim().split(/\s+/).length > 4);
}
