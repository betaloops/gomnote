/**
 * Words the ASR engine was unsure of. whisper-server gives a probability per token,
 * Soniox a confidence per token. They are kept as `Segment.doubt` so
 * the app can underline doubtful words, and whether "unsure" means "wrong" can be measured
 * against a reference transcript (gomnote-lab).
 *
 * Pure. Deterministic. The renderer has its own copy of doubtRanges (scripts cannot import).
 */
import type { Doubt, Segment, WordTime } from "../../core/types.js";

/**
 * Words below this are stored. Higher than any threshold the app shows, so thresholds up to it
 * can be compared on one run. Words at or above it are "sure" (or the engine gave nothing).
 */
export const DOUBT_KEEP = 0.8;

const WORDY = /[\p{L}\p{N}]/u;
/** The letters/digits of a word, outer punctuation off: " campaign," → "campaign". */
const core = (s: string) => s.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/**
 * Tokens → doubtful words. A token with a leading space starts a word, one without continues
 * it ("cam" "pên" are two words, " camp" "aign" one). A word is as sure as its least sure piece;
 * pieces without a letter or digit (",", ".") do not count: whisper is often unsure where a comma
 * goes, which says nothing about the word. Undefined when the engine gave no probability at all.
 */
export function doubtsOf(tokens: Pick<WordTime, "text" | "p">[] | undefined, keep = DOUBT_KEEP): Doubt[] | undefined {
  if (!tokens?.some((t) => typeof t.p === "number")) return undefined;
  const words: { text: string; p: number }[] = [];
  let pending = "";
  for (const t of tokens) {
    if (!t.text.trim()) {
      pending += t.text;
      continue;
    }
    const text = pending + t.text;
    pending = "";
    const p = typeof t.p === "number" && WORDY.test(t.text) ? t.p : 1;
    const last = words[words.length - 1];
    if (!last || /^\s/.test(text)) words.push({ text, p });
    else {
      last.text += text;
      last.p = Math.min(last.p, p);
    }
  }
  const out: Doubt[] = [];
  for (const w of words) {
    const c = core(w.text);
    if (c && w.p < keep) out.push({ w: c, p: Math.round(w.p * 100) / 100 });
  }
  return out;
}

const isWordChar = (ch: string | undefined) => !!ch && WORDY.test(ch);

/**
 * Where each doubt is in `text`: matched in order, each after the previous match, whole words
 * only ("cam" never inside "campaign"). A doubt not found (a later layer rewrote it: tầng 3 turned
 * "cam pên" into "campaign") is skipped and does not move the cursor.
 */
export function doubtRanges(text: string, doubts: Doubt[] | undefined): { from: number; to: number; p: number }[] {
  const out: { from: number; to: number; p: number }[] = [];
  let cursor = 0;
  for (const d of doubts ?? []) {
    if (!d.w) continue;
    for (let i = text.indexOf(d.w, cursor); i >= 0; i = text.indexOf(d.w, i + 1)) {
      if (isWordChar(text[i - 1]) || isWordChar(text[i + d.w.length])) continue;
      out.push({ from: i, to: i + d.w.length, p: d.p });
      cursor = i + d.w.length;
      break;
    }
  }
  return out;
}

/** The doubts of `seg` that fall inside text[from, to) of `fullText` (a segment cut in parts). */
export function doubtsIn(fullText: string, doubts: Doubt[] | undefined, from: number, to: number): Doubt[] | undefined {
  if (!doubts) return undefined;
  return doubtRanges(fullText, doubts)
    .filter((r) => r.from >= from && r.to <= to)
    .map((r) => ({ w: fullText.slice(r.from, r.to), p: r.p }));
}

/** Two segments' doubts after joining their text (joinSentences). */
export function joinDoubts(a: Segment, b: Segment): Doubt[] | undefined {
  if (!a.doubt && !b.doubt) return undefined;
  return [...(a.doubt ?? []), ...(b.doubt ?? [])];
}
