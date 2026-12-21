/** Vietnamese-aware normalization: strip diacritics, đ→d, lowercase. Pure. */

export function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
}

export function norm(s: string): string {
  return stripDiacritics(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export interface WordSpan {
  /** Original text of the word (no surrounding whitespace). */
  raw: string;
  /** Normalized form (no punctuation, no diacritics, lowercase). */
  n: string;
  start: number;
  end: number;
}

/** Split into words with char offsets, so replacements keep surrounding punctuation/spacing. */
export function words(text: string): WordSpan[] {
  const out: WordSpan[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push({ raw: m[0], n: norm(m[0]).replace(/\s+/g, ""), start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Levenshtein distance with early exit when it exceeds `max`. */
export function levenshtein(a: string, b: string, max = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (cur[j]! < rowMin) rowMin = cur[j]!;
    }
    if (rowMin > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length]!;
}
