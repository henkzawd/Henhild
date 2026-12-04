/**
 * "Trengs innen": reminders 30 and 7 days before the date, and on the day, for wishes not yet bought.
 * Pure, so it can be tested.
 */

export type NeededStage = "30" | "7" | "0";

const DAY = 86_400_000;
export const daysUntil = (today: string, date: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);

/** Which reminder is due now, or null. A missed morning is caught up the next day; each stage is sent once. */
export function neededReminder(neededBy: string | null, alreadySent: string | null, today: string): NeededStage | null {
  if (!neededBy) return null;
  const left = daysUntil(today, neededBy);
  if (left < -1) return null; // Past the date: stop nagging.
  const stage: NeededStage | null = left <= 0 ? "0" : left <= 7 ? "7" : left <= 30 ? "30" : null;
  if (!stage) return null;
  const rank = { "30": 1, "7": 2, "0": 3 } as const;
  const sent = alreadySent && alreadySent in rank ? rank[alreadySent as NeededStage] : 0;
  return rank[stage] > sent ? stage : null;
}

/** Close to the date, prices are checked every day instead of every week. */
export function checkDailyBecauseNeeded(neededBy: string | null, today: string) {
  return !!neededBy && daysUntil(today, neededBy) <= 30 && daysUntil(today, neededBy) >= -1;
}

/** "i dag", "i morgen", "om 5 dager", "om 3 uker". */
export function describeLeft(left: number) {
  if (left < 0) return "datoen er passert";
  if (left === 0) return "i dag";
  if (left === 1) return "i morgen";
  if (left < 14) return `om ${left} dager`;
  return `om ${Math.round(left / 7)} uker`;
}
