/** A child portion counts as half an adult portion. Baseline: 2 adults + 1 child = 2.5. */
export const CHILD_FACTOR = 0.5;
export const DEFAULT_ADULTS = 2;
export const DEFAULT_CHILDREN = 1;

export function portions(adults: number, children: number) {
  return adults + children * CHILD_FACTOR;
}

export function scaleFactor(baseServings: number, adults: number, children: number) {
  if (baseServings <= 0) return 1;
  return portions(adults, children) / baseServings;
}

/** Units where fractions read naturally ("½ boks"); everything else is rounded to a sensible step. */
const COUNT_UNITS = new Set([
  "stk", "boks", "pk", "pakke", "pose", "beger", "potte", "glass", "fedd", "terning", "tube", "bunt", "skive", "skiver", "klype", "neve", "ss", "ts",
]);

export function scaleQuantity(quantity: number | null, factor: number, unit: string | null) {
  if (quantity === null) return null;
  const raw = quantity * factor;
  if (raw === 0) return 0;
  if (unit && COUNT_UNITS.has(unit.toLowerCase())) return Math.max(0.5, Math.round(raw * 2) / 2);
  if (unit === "g" || unit === "ml") return raw >= 100 ? Math.round(raw / 25) * 25 : Math.round(raw / 5) * 5 || raw;
  return Math.round(raw * 10) / 10;
}

const FRACTIONS: Record<string, string> = { "0.5": "½", "0.25": "¼", "0.75": "¾" };

export function formatQuantity(quantity: number | null, unit: string | null) {
  if (quantity === null) return unit ?? "";
  const whole = Math.floor(quantity);
  const frac = Math.round((quantity - whole) * 100) / 100;
  let text: string;
  if (frac === 0) text = String(whole);
  else if (FRACTIONS[String(frac)]) text = `${whole > 0 ? whole : ""}${FRACTIONS[String(frac)]}`;
  else text = quantity.toLocaleString("nb-NO", { maximumFractionDigits: 1 });
  return unit ? `${text} ${unit}` : text;
}

export function describePortions(adults: number, children: number) {
  const a = `${adults} ${adults === 1 ? "voksen" : "voksne"}`;
  if (children === 0) return a;
  return `${a} + ${children} ${children === 1 ? "barn" : "barn"}`;
}
