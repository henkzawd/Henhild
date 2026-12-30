/** Lower case without accents, so «creme fraiche» finds «Crème fraîche». */
const simple = (s: string) => s.toLocaleLowerCase("nb-NO").normalize("NFD").replace(/\p{M}/gu, "");

export type Searchable = { title: string; keywords: string };

/** Recipes where every word is found in the name, the ingredients or the rest. Hits in the name come first. */
export function searchRecipes<T extends Searchable>(list: T[], query: string): T[] {
  const words = simple(query).split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  const inName: T[] = [];
  const elsewhere: T[] = [];
  for (const r of list) {
    const title = simple(r.title);
    if (words.every((w) => title.includes(w))) inName.push(r);
    else {
      const all = `${title} ${simple(r.keywords)}`;
      if (words.every((w) => all.includes(w))) elsewhere.push(r);
    }
  }
  return [...inName, ...elsewhere];
}
