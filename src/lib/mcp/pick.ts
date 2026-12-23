/**
 * Finds the one thing a name points at: the exact name, or else the only one that has it as a whole word
 * ("vask" → "Vask badet"). When it could be several, or only something similar ("melk" → "Kokosmelk"), nothing is
 * picked and the ones it could be are returned, so nobody ticks off the wrong thing.
 */
export function pickByName<T>(rows: T[], nameOf: (row: T) => string, wanted: string): { match: T } | { match: null; like: string[] } {
  const want = wanted.trim().toLowerCase();
  const name = (r: T) => nameOf(r).trim().toLowerCase();
  const exact = rows.filter((r) => name(r) === want);
  if (exact.length) return { match: exact[0] };
  const words = (s: string) => ` ${s.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const whole = want ? rows.filter((r) => words(name(r)).includes(words(want))) : [];
  if (whole.length === 1) return { match: whole[0] };
  const like = whole.length ? whole : want ? rows.filter((r) => name(r).includes(want)) : [];
  return { match: null, like: [...new Set(like.map(nameOf))].slice(0, 6) };
}
