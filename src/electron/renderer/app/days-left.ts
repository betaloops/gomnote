/** From how many days before its end the plan's tag counts down. */
const SOON = 3;

/**
 * Days that something ending at `until` (ISO time) still works, today included, on this computer's calendar: 1 = today is the last
 * one. An end at midnight belongs to the day before. null = it has ended, has no end, or ends later than SOON.
 */
export function daysLeft(until: string | null, now: number): number | null {
  if (!until || Date.parse(until) <= now) return null;
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(Date.parse(until) - 1) - midnight(now)) / 86_400_000) + 1; // rounded: a day of 23 or 25 hours
  return days <= SOON ? days : null;
}
