/** The part of a transcript a timestamp of the summary points at: for its peek (peek.ts) and the jump in the column (actions.ts). */

/** Paragraphs shown on each side: two, and a third when those two say little ("Dạ.", "Ừ đúng rồi."). */
const MIN = 2;
const MAX = 3;
const ENOUGH_CHARS = 160;

export interface Passage<T> {
  segs: T[];
  /** The paragraph at the timestamp. */
  at: T;
}

/**
 * Index of the paragraph at a timestamp, -1 = an empty transcript. A timestamp is the start of a paragraph without its
 * fraction (output/markdown.ts formatTime): one that starts anywhere in that second is meant, 12.9 as much as 12.1.
 */
export function indexAt(segs: readonly { start: number }[], sec: number): number {
  let i = segs.length ? 0 : -1;
  for (let k = 0; k < segs.length; k++) if (segs[k]!.start < sec + 1) i = k;
  return i;
}

/** The paragraph at `sec` with those before and after it; null = an empty transcript. `segs` in order of time. */
export function passageAt<T extends { start: number; text: string }>(segs: readonly T[], sec: number): Passage<T> | null {
  const i = indexAt(segs, sec);
  if (i < 0) return null;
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
