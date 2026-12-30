import { addDays } from "@/lib/dates";

/**
 * Dishes that have to be started the evening before (a marinade, dough that rises overnight). The reminder is worked
 * out from whatever is planned the next day, never stored, so it follows the dish when it is moved, swapped or removed.
 */
export function needsDayBefore(recipe: { tags?: string[] | null; steps?: string[] | null } | null | undefined): boolean {
  if (!recipe) return false;
  if (recipe.tags?.some((t) => /(dagen|kvelden) før/i.test(t))) return true;
  return (recipe.steps ?? []).some(
    (step) =>
      /^\s*(dagen|kvelden) før\b/i.test(step) ||
      step.split(/(?<=[.!?])\s+/).some((s) => /(over|gjennom) natt(en|a)/i.test(s) && !/(?<![a-zæøå])(kan|eller|gjerne|evt\.?|eventuelt)(?![a-zæøå])/i.test(s)),
  );
}

const DAYS = ["mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag", "søndag"];
const word = (w: string) => new RegExp(`(?<![a-zæøå])(?:${w})(?![a-zæøå])`, "i");
const DAY_WORDS = DAYS.map((d) => word(`${d}(?:en|ens|s)?`));
const NEXT = word("i morgen");
const LAST = word("i går");
const TONIGHT = word("i kveld|i dag");

/** The day a weekday name in a note means: the nearest one. */
function dateOf(weekday: number, from: string) {
  const own = (new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7;
  const ahead = (weekday - own + 7) % 7;
  return addDays(from, ahead > 3 ? ahead - 7 : ahead);
}

/**
 * A note is plain text, so it can speak of another day ("Resten spises torsdag"). When the dinners on some days have
 * changed, the sentences about those days no longer hold and are dropped; the rest of the note stays.
 * `date` is the day the note was written for. `moved`: its dish is on its way to another day.
 */
export function tidyNote(note: string | null, date: string, changed: string[], moved = false): string | null {
  if (!note) return null;
  const kept = note
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter((s) => {
      const about = DAY_WORDS.flatMap((re, i) => (re.test(s) ? [dateOf(i, date)] : []));
      if (NEXT.test(s)) about.push(addDays(date, 1));
      if (LAST.test(s)) about.push(addDays(date, -1));
      const others = about.filter((d) => d !== date);
      if (others.some((d) => changed.includes(d))) return false;
      return !moved || !(NEXT.test(s) || LAST.test(s) || about.includes(date) || (TONIGHT.test(s) && others.length > 0));
    });
  return kept.join(" ") || null;
}

type OnDay = { date: string; adults: number; children: number; note: string | null };
const usual = (e: OnDay) => e.adults === 2 && e.children === 1;

/**
 * Two dinners trade days. Who is home belongs to the day, not to the dish, so the number of people stays, and so does
 * a note on a day with an unusual number ("Henrik på julebord"). Other notes go with the dish.
 */
export function tradeDays<T extends OnDay>(a: T, b: T): { a: OnDay; b: OnDay } {
  const samePeople = a.adults === b.adults && a.children === b.children;
  const days = [a.date, b.date];
  const land = (dish: T, day: T): OnDay => {
    const stays = !samePeople && !usual(day) ? tidyNote(day.note, day.date, days) : null;
    const follows = samePeople || usual(dish) ? tidyNote(dish.note, dish.date, days, true) : null;
    return { date: day.date, adults: day.adults, children: day.children, note: [stays, follows].filter(Boolean).join(" ") || null };
  };
  return { a: land(a, b), b: land(b, a) };
}
