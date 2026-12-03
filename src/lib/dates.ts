export const TIME_ZONE = "Europe/Oslo";

export function formatLongDate(date: Date) {
  const s = new Intl.DateTimeFormat("nb-NO", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: TIME_ZONE,
  }).format(date);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function greeting(date: Date) {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: TIME_ZONE }).format(date),
  );
  if (hour < 5) return "God natt";
  if (hour < 10) return "God morgen";
  if (hour < 17) return "Hei";
  return "God kveld";
}

/** Today's date in Oslo as YYYY-MM-DD. */
export function todayInOslo(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(now);
}

/** Date-only arithmetic on YYYY-MM-DD strings (no time zone involved). */
export function addDays(isoDate: string, days: number) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week containing isoDate. */
export function mondayOf(isoDate: string) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const weekday = (d.getUTCDay() + 6) % 7; // 0 = Monday
  return addDays(isoDate, -weekday);
}

export function formatDay(isoDate: string, opts: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "short" }) {
  const s = new Intl.DateTimeFormat("nb-NO", { ...opts, timeZone: "UTC" }).format(new Date(`${isoDate}T00:00:00Z`));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** ISO week number, for headings like "Uke 49". */
export function weekNumber(isoDate: string) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}
