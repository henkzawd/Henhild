/**
 * Joins what the speech recogniser has heard so far with what was already in the box.
 * Some phones (Chrome on Android) send each new piece with the earlier ones repeated in it,
 * so a piece that already contains the one before it replaces it instead of being added.
 */
export function mergeDictation(before: string, pieces: string[]) {
  const kept: string[] = [];
  for (const raw of pieces) {
    const piece = raw.trim();
    if (!piece) continue;
    const last = kept[kept.length - 1];
    if (last && piece.toLowerCase().startsWith(last.toLowerCase())) kept[kept.length - 1] = piece;
    else if (last && last.toLowerCase().startsWith(piece.toLowerCase())) continue;
    else kept.push(piece);
  }
  const spoken = kept.join(" ");
  const base = before.trimEnd();
  if (!spoken) return before;
  return base ? `${base} ${spoken}` : spoken.charAt(0).toUpperCase() + spoken.slice(1);
}
