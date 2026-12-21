/**
 * Word timing for the transcript player: when each word of a segment's FINAL text is spoken.
 *
 * The ASR engine times its own words (whisper DTW, Soniox tokens); tầng 3 and tầng 4 then
 * rewrite some of them ("cam pên" → "campaign"). The final words are aligned to the raw ones
 * (LCS on normalized words): a word that survived keeps its time, a rewritten run takes the
 * times of the raw run it replaced, spread over it. Pure.
 *
 * Stored in note.json as `wt`: one start time (meeting seconds) per whitespace-separated token
 * of `text`, in order (the renderer splits the text the same way: /\S+/g).
 */
import { norm } from "../lang/normalize.js";

/** Whitespace-separated tokens of a text, with char offsets. Same split as the renderer. */
export function tokenSpans(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const m of text.matchAll(/\S+/g)) out.push({ from: m.index, to: m.index + m[0].length });
  return out;
}

const key = (w: string) => norm(w).replace(/\s+/g, "");
/** Above this many cells the LCS is skipped (no timing for that segment; the renderer estimates). */
const MAX_CELLS = 400_000;

/**
 * Start time of each token of `text`, from the engine's timed words (`raw`, in order).
 * Undefined when there is nothing to align with.
 */
export function wordTimes(text: string, raw: { text: string; start: number }[], start: number, end: number): number[] | undefined {
  const fin = tokenSpans(text).map((t) => key(text.slice(t.from, t.to)));
  const rk = raw.map((w) => key(w.text));
  const n = fin.length;
  const m = rk.length;
  if (!n || !m || n * m > MAX_CELLS) return undefined;
  // LCS table (suffix form), then walk it to get matched pairs.
  const w = m + 1;
  const L = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * w + j] = fin[i] && fin[i] === rk[j] ? L[(i + 1) * w + j + 1]! + 1 : Math.max(L[(i + 1) * w + j]!, L[i * w + j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (fin[i] && fin[i] === rk[j]) pairs.push([i++, j++]);
    else if (L[(i + 1) * w + j]! >= L[i * w + j + 1]!) i++;
    else j++;
  }
  const rawAt = (j: number) => Math.min(Math.max(raw[j]!.start, start), end);
  const out = new Array<number>(n);
  // Anchors: the matched pairs, plus virtual ones before the first and after the last word.
  const anchors: [number, number][] = [[-1, -1], ...pairs, [n, m]];
  for (let a = 0; a + 1 < anchors.length; a++) {
    const [i0, j0] = anchors[a]!;
    const [i1, j1] = anchors[a + 1]!;
    if (i0 >= 0) out[i0] = rawAt(j0);
    const k = i1 - i0 - 1; // final tokens with no match
    if (!k) continue;
    const r = j1 - j0 - 1; // raw words they replaced
    const t0 = i0 >= 0 ? rawAt(j0) : start;
    const t1 = j1 < m ? rawAt(j1) : end;
    for (let q = 0; q < k; q++) {
      // Spread a rewritten run over the raw run it replaced; nothing replaced: between the anchors.
      out[i0 + 1 + q] =
        r > 0 ? rawAt(j0 + 1 + Math.floor((q * r) / k)) : i0 < 0 && q === 0 ? t0 : t0 + ((t1 - t0) * (q + (i0 < 0 ? 0 : 1))) / (k + 1);
    }
  }
  // DTW times can step back a little; the first word starts with the segment.
  let prev = start;
  return out.map((t, i) => {
    const v = i === 0 ? start : Math.min(Math.max(t, prev), end);
    prev = v;
    return Math.round(v * 100) / 100;
  });
}
