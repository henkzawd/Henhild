import { fromOsloParts, osloParts } from "./recurrence";

export type SnoozePreset = "1h" | "kveld" | "morgen" | "uke";

export const SNOOZE_LABELS: Record<SnoozePreset, string> = {
  "1h": "1 time",
  kveld: "I kveld",
  morgen: "I morgen",
  uke: "Neste uke",
};

/** When a snoozed task should come back. "I kveld" is 19:00 (or in an hour if it is already evening). */
export function snoozeUntil(preset: SnoozePreset, now = new Date()): Date {
  const p = osloParts(now);
  switch (preset) {
    case "1h":
      return new Date(now.getTime() + 60 * 60_000);
    case "kveld":
      return p.hour >= 18 ? new Date(now.getTime() + 60 * 60_000) : fromOsloParts({ ...p, hour: 19, minute: 0 });
    case "morgen":
      return fromOsloParts({ ...p, day: p.day + 1, hour: 8, minute: 0 });
    case "uke":
      return fromOsloParts({ ...p, day: p.day + 7, hour: 8, minute: 0 });
  }
}
