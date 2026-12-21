/**
 * Where two transcripts of the same meeting differ (two versions of a note: another LLM's tầng 4,
 * another ASR run). Word-level diff, Myers O(ND) in linear space; pure, no I/O.
 *
 * Segment ids and boundaries differ between runs, so each transcript is one word sequence; the
 * differences are mapped back onto the segments of the transcript shown, as character ranges.
 * Words compare without case and without surrounding punctuation ("đi." = "Đi"), with diacritics
 * ("cài" ≠ "cái": that is a different word).
 */

export interface DiffSegment {
  id: string;
  text: string;
}

/**
 * A difference inside one segment of the transcript shown: [from, to) is text the other version
 * does not have (or has differently); from === to marks a place where only the other version has
 * words. `other` is what the other version says there ("" = nothing).
 */
export interface DiffMark {
  from: number;
  to: number;
  other: string;
}

export interface TranscriptDiff {
  marks: Record<string, DiffMark[]>;
  /** Places that differ (one per run of changed words, however many segments it spans). */
  changes: number;
  /** Words of the transcript shown that differ, and its word count. */
  changedWords: number;
  words: number;
}

interface Tok {
  seg: number;
  from: number;
  to: number;
  key: string;
  surface: string;
}

const WORD = /\S+/gu;
const EDGE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

function tokens(segs: DiffSegment[]): Tok[] {
  const out: Tok[] = [];
  segs.forEach((s, seg) => {
    for (const m of s.text.matchAll(WORD)) {
      const key = m[0].replace(EDGE, "").toLowerCase();
      if (key) out.push({ seg, from: m.index!, to: m.index! + m[0].length, key, surface: m[0] });
    }
  });
  return out;
}

/** Pairs (i, j) of a longest common subsequence of a and b, increasing. */
export function lcsPairs(a: readonly string[], b: readonly string[]): [number, number][] {
  const out: [number, number][] = [];

  // Furthest-reaching snake in the middle of an optimal edit path of a[a0,a1) → b[b0,b1).
  const midSnake = (a0: number, a1: number, b0: number, b1: number): [number, number, number, number] => {
    const N = a1 - a0;
    const M = b1 - b0;
    const delta = N - M;
    const odd = (delta & 1) !== 0;
    const D = Math.ceil((N + M) / 2);
    const off = D + 1;
    const vf = new Int32Array(2 * D + 3);
    const vb = new Int32Array(2 * D + 3);
    for (let d = 0; d <= D; d++) {
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && vf[off + k - 1]! < vf[off + k + 1]!) ? vf[off + k + 1]! : vf[off + k - 1]! + 1;
        let y = x - k;
        const xs = x;
        const ys = y;
        while (x < N && y < M && a[a0 + x] === b[b0 + y]) {
          x++;
          y++;
        }
        vf[off + k] = x;
        const c = delta - k;
        if (odd && c >= -(d - 1) && c <= d - 1 && x + vb[off + c]! >= N) return [a0 + xs, b0 + ys, a0 + x, b0 + y];
      }
      for (let c = -d; c <= d; c += 2) {
        let x = c === -d || (c !== d && vb[off + c - 1]! < vb[off + c + 1]!) ? vb[off + c + 1]! : vb[off + c - 1]! + 1;
        let y = x - c;
        const xs = x;
        const ys = y;
        while (x < N && y < M && a[a1 - 1 - x] === b[b1 - 1 - y]) {
          x++;
          y++;
        }
        vb[off + c] = x;
        const k = delta - c;
        if (!odd && k >= -d && k <= d && x + vf[off + k]! >= N) return [a1 - x, b1 - y, a1 - xs, b1 - ys];
      }
    }
    throw new Error("diff: no middle snake"); // unreachable
  };

  const rec = (a0: number, a1: number, b0: number, b1: number): void => {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([a0++, b0++]);
    let s = 0;
    while (a0 < a1 - s && b0 < b1 - s && a[a1 - 1 - s] === b[b1 - 1 - s]) s++;
    a1 -= s;
    b1 -= s;
    if (a0 < a1 && b0 < b1) {
      const [x, y, u, v] = midSnake(a0, a1, b0, b1);
      rec(a0, x, b0, y);
      for (let i = 0; i < u - x; i++) out.push([x + i, y + i]);
      rec(u, a1, v, b1);
    }
    for (let i = 0; i < s; i++) out.push([a1 + i, b1 + i]);
  };

  rec(0, a.length, 0, b.length);
  return out;
}

/** Tooltip text: long runs are cut (a whole hallucinated chunk would fill the screen). */
const MAX_OTHER = 300;

export function transcriptDiff(shown: DiffSegment[], other: DiffSegment[]): TranscriptDiff {
  const a = tokens(shown);
  const b = tokens(other);
  const pairs = lcsPairs(
    a.map((t) => t.key),
    b.map((t) => t.key),
  );
  const marks: Record<string, DiffMark[]> = {};
  const add = (seg: number, m: DiffMark) => (marks[shown[seg]!.id] ??= []).push(m);
  let changes = 0;
  let changedWords = 0;

  // Gaps between matched pairs (and after the last one) are the hunks.
  let ai = 0;
  let bi = 0;
  for (const [i, j] of [...pairs, [a.length, b.length] as [number, number]]) {
    if (i > ai || j > bi) {
      changes++;
      changedWords += i - ai;
      let text = b
        .slice(bi, j)
        .map((t) => t.surface)
        .join(" ");
      if (text.length > MAX_OTHER) text = `${text.slice(0, MAX_OTHER)}…`;
      if (i > ai) {
        // Changed words of the transcript shown, one mark per segment they span.
        for (let k = ai; k < i; ) {
          const seg = a[k]!.seg;
          let e = k;
          while (e + 1 < i && a[e + 1]!.seg === seg) e++;
          add(seg, { from: a[k]!.from, to: a[e]!.to, other: text });
          k = e + 1;
        }
      } else if (a.length) {
        // Only the other version has words here: a point after the previous word (or before the first).
        const at = ai > 0 ? a[ai - 1]! : a[0]!;
        const pos = ai > 0 ? at.to : at.from;
        add(at.seg, { from: pos, to: pos, other: text });
      }
    }
    ai = i + 1;
    bi = j + 1;
  }
  for (const list of Object.values(marks)) list.sort((x, y) => x.from - y.from || x.to - y.to);
  return { marks, changes, changedWords, words: a.length };
}
