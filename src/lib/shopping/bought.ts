import { buildShoppingFromMenu, type MenuEntryInput, type ShoppingDraft } from "./from-menu";
import { itemKey } from "./parse-input";
import { toBase } from "./prices";
import { normalizeName } from "./running-low";

type Line = { name: string; quantity: number | null; unit: string | null };

const tidy = (n: number) => Math.round(n * 100) / 100;

/**
 * What is still missing when some of a menu's list is bought already. "500 g kjøttdeig" with 400 g in the basket
 * leaves 100 g; amounts that can't be compared (or have none) count as bought.
 */
export function withoutBought<T extends Line>(lines: T[], bought: Line[]): T[] {
  const left = bought.map((b) => ({ name: normalizeName(b.name), ...toBase(b.quantity, b.unit) }));
  const out: T[] = [];
  for (const line of lines) {
    const mine = left.filter((b) => b.name === normalizeName(line.name));
    if (!mine.length) {
      out.push(line);
      continue;
    }
    const need = toBase(line.quantity, line.unit);
    if (need.amount === null || mine.some((b) => b.amount === null || b.base !== need.base)) continue;
    const have = mine.reduce((sum, b) => sum + b.amount!, 0);
    if (have >= need.amount * 0.98) {
      // What is over covers the same thing further down.
      let used = need.amount;
      for (const b of mine) {
        const take = Math.min(used, b.amount!);
        b.amount = b.amount! - take;
        used -= take;
      }
      continue;
    }
    mine.forEach((b) => (b.amount = 0));
    out.push({ ...line, quantity: tidy((line.quantity! * (need.amount - have)) / need.amount) });
  }
  return out;
}

/**
 * What one dinner needs beyond what the week already has. Counted for the whole week, since the other dinners use the
 * same groceries, but never more than the dinner itself takes.
 */
export function missingForDinner(entries: (MenuEntryInput & { id: string })[], entryId: string, have: Line[]): ShoppingDraft[] {
  const own = new Map(
    buildShoppingFromMenu(entries.filter((e) => e.id === entryId))
      .filter((l) => !l.optional)
      .map((l) => [itemKey(l.name, l.unit), l]),
  );
  const week = buildShoppingFromMenu(entries).filter((l) => !l.optional);
  return withoutBought(week, have).flatMap((l) => {
    const mine = own.get(itemKey(l.name, l.unit));
    if (!mine) return [];
    return [{ ...mine, quantity: l.quantity === null || mine.quantity === null ? mine.quantity : Math.min(l.quantity, mine.quantity) }];
  });
}
