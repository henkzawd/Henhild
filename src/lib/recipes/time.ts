export type Difficulty = "enkel" | "middels" | "krevende";

export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  enkel: "Enkel",
  middels: "Middels",
  krevende: "Krevende",
};

/**
 * Splits kitchen time into hands-on and waiting time.
 * "Mest aktiv" when you are busy almost the whole time, "Mye ventetid" when the oven or pot does the work.
 */
export function describeTime(total: number | null, active: number | null) {
  if (!total) return null;
  const hands = active ?? null;
  const waiting = hands === null ? null : Math.max(0, total - hands);
  let kind: "aktiv" | "blandet" | "passiv" | null = null;
  if (hands !== null) {
    const share = hands / total;
    kind = share >= 0.75 ? "aktiv" : share <= 0.4 ? "passiv" : "blandet";
  }
  const label = kind === "aktiv" ? "Mest aktiv tid" : kind === "passiv" ? "Mye ventetid" : kind === "blandet" ? "Litt av begge" : null;
  return { total, active: hands, waiting, kind, label };
}
