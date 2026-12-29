/** The part of a transcript around a moment, for the peek of a timestamp (peek.ts). */

/** What is said within half a second after the timestamp counts as at it (as the jump in the transcript, actions.ts). */
const NEAR_SEC = 0.5;
/** Paragraphs shown on each side: two, and a third when those two say little ("Dạ.", "Ừ đúng rồi."). */
const MIN = 2;
const MAX = 3;
const ENOUGH_CHARS = 160;

export interface Passage<T> {
  segs: T[];
  /** The paragraph at the timestamp. */
  at: T;
}

/** The paragraph at `sec` with those before and after it; null = an empty transcript. `segs` in order of time. */
export function passageAt<T extends { start: number; text: string }>(segs: readonly T[], sec: number): Passage<T> | null {
  if (!segs.length) return null;
  let i = 0;
  for (let k = 0; k < segs.length; k++) if (segs[k]!.start <= sec + NEAR_SEC) i = k;
  const side = (dir: 1 | -1): number => {
    let n = 0;
    let chars = 0;
    while (n < MAX && segs[i + dir * (n + 1)] && (n < MIN || chars < ENOUGH_CHARS)) {
      n++;
      chars += segs[i + dir * n]!.text.length;
    }
    return n;
  };
  return { segs: segs.slice(i - side(-1), i + side(1) + 1), at: segs[i]! };
}
