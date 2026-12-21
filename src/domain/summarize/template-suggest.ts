/**
 * Which summary template to suggest for a meeting just started, from the meetings before it (docs/design/summary-templates.md
 * "Template suggestion"). A recurring meeting (the weekly team meeting on Monday 9:00, the daily stand-up at 9:30) has the same
 * weekday or the same time every day, and the user chose a template for it before. Only a suggestion: the app shows it,
 * the user applies it. Pure: local time from Date, the caller lists the meetings.
 */

export interface PastMeeting {
  /** Start, epoch ms. */
  startMs: number;
  /** The template the user chose for it (session.json `template`); none = not a choice to learn from. */
  template?: string | null;
}

/** How far back to look, and how far the start time may be off. */
export const RECURRING = {
  weeks: 8,
  slackMin: 45,
  /** Same time on other weekdays: this many distinct days in the last `dailyDays` make it a daily meeting. */
  dailyMin: 3,
  dailyDays: 14,
} as const;

const DAY = 86_400_000;

/** Minutes between two times of day, across midnight. */
function minutesApart(a: Date, b: Date): number {
  const d = Math.abs(a.getHours() * 60 + a.getMinutes() - (b.getHours() * 60 + b.getMinutes()));
  return Math.min(d, 1440 - d);
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/**
 * The template of the meetings that recur at this time: same weekday and time (±slack) within `weeks`, or the same time on
 * `dailyMin` different days within `dailyDays`. The most chosen one wins, the latest on a tie. null: no pattern, or only
 * "general" (nothing to suggest).
 */
export function recurringTemplate(nowMs: number, past: readonly PastMeeting[], o = RECURRING): string | null {
  const now = new Date(nowMs);
  const sameTime = past.filter((m) => {
    if (!m.template || m.template === "general" || m.startMs >= nowMs || nowMs - m.startMs > o.weeks * 7 * DAY) return false;
    return minutesApart(new Date(m.startMs), now) <= o.slackMin;
  });
  const weekly = sameTime.filter((m) => new Date(m.startMs).getDay() === now.getDay());
  const recent = sameTime.filter((m) => nowMs - m.startMs <= o.dailyDays * DAY);
  const daily = new Set(recent.map((m) => dayKey(new Date(m.startMs)))).size >= o.dailyMin ? recent : [];
  const pool = [...new Set([...weekly, ...daily])];
  if (!pool.length) return null;
  const score = new Map<string, { n: number; last: number }>();
  for (const m of pool) {
    const s = score.get(m.template!) ?? { n: 0, last: 0 };
    s.n++;
    s.last = Math.max(s.last, m.startMs);
    score.set(m.template!, s);
  }
  return [...score.entries()].sort((a, b) => b[1].n - a[1].n || b[1].last - a[1].last)[0]![0];
}
