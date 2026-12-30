/**
 * Parses a free-text ingredient line ("2 dl matfløte", "1/2 boks hakkede tomater", "salt")
 * into quantity, unit and name. Used when importing recipes from a link.
 */
const UNIT_ALIASES: Record<string, string> = {
  g: "g", gram: "g", kg: "kg", kilo: "kg",
  dl: "dl", l: "l", liter: "l", ml: "ml", cl: "cl",
  ss: "ss", spiseskje: "ss", spiseskjeer: "ss",
  ts: "ts", teskje: "ts", teskjeer: "ts",
  krm: "krm", klype: "klype",
  stk: "stk", stykk: "stk", stykker: "stk",
  fedd: "fedd", boks: "boks", bokser: "boks", pk: "pk", pakke: "pk", pakker: "pk",
  pose: "pose", poser: "pose", beger: "beger", glass: "glass", potte: "potte", bunt: "bunt",
  terning: "terning", terninger: "terning", skive: "skive", skiver: "skive",
};

const UNICODE_FRACTIONS: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3 };

export type ParsedIngredient = { quantity: number | null; unit: string | null; name: string };

export function parseNumber(token: string): number | null {
  if (UNICODE_FRACTIONS[token] !== undefined) return UNICODE_FRACTIONS[token];
  const mixed = token.match(/^(\d+)([½¼¾⅓⅔])$/);
  if (mixed) return Number(mixed[1]) + UNICODE_FRACTIONS[mixed[2]];
  const frac = token.match(/^(\d+)\/(\d+)$/);
  if (frac && Number(frac[2]) !== 0) return Number(frac[1]) / Number(frac[2]);
  const range = token.match(/^(\d+(?:[.,]\d+)?)[-–](\d+(?:[.,]\d+)?)$/);
  if (range) return Number(range[2].replace(",", "."));
  if (/^\d+(?:[.,]\d+)?$/.test(token)) return Number(token.replace(",", "."));
  return null;
}

export function parseIngredientLine(line: string): ParsedIngredient {
  const clean = line.replace(/\s+/g, " ").trim();
  const tokens = clean.split(" ");
  let i = 0;
  let quantity: number | null = null;

  const first = parseNumber(tokens[0] ?? "");
  if (first !== null) {
    quantity = first;
    i = 1;
    // "1 1/2 dl"
    const second = tokens[1] ? parseNumber(tokens[1]) : null;
    if (second !== null && second < 1) {
      quantity += second;
      i = 2;
    }
  }

  let unit: string | null = null;
  const unitToken = tokens[i]?.toLowerCase().replace(/\.$/, "");
  if (unitToken && UNIT_ALIASES[unitToken] && tokens.length > i + 1) {
    unit = UNIT_ALIASES[unitToken];
    i += 1;
  }

  const name = tokens.slice(i).join(" ").trim() || clean;
  return { quantity, unit, name: name.charAt(0).toUpperCase() + name.slice(1) };
}
