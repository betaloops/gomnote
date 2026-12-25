/**
 * Bold and italic as text: one line of markdown ↔ runs of words with their marks. Pure, no page. The pattern is that of
 * src/domain/output/marks.ts (the window imports nothing from there; test/electron/marks.test.ts compares the two).
 */

export interface Run {
  s: string;
  b: boolean;
  i: boolean;
}

/** A single `*` counts only around whole words, so that "2*3*4" and "* point" stay as typed. */
const MARK = /\*\*\*([^*]+)\*\*\*|\*\*(?=\*?[^*])(.+?)\*\*(?!\*)|(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]*[^\s*])\*(?![\p{L}\p{N}*])/gu;

/** Marks → tags, for a line already escaped (markdown.ts). */
export function marksHtml(s: string): string {
  return s.replace(MARK, (_m, both?: string, bold?: string, italic?: string) =>
    both !== undefined
      ? `<strong><em>${both}</em></strong>`
      : bold !== undefined
        ? `<strong>${marksHtml(bold)}</strong>`
        : `<em>${italic}</em>`,
  );
}

function add(out: Run[], r: Run): void {
  const last = out[out.length - 1];
  if (!r.s) return;
  if (last && last.b === r.b && last.i === r.i) last.s += r.s;
  else out.push({ ...r });
}

/** A line of markdown → its runs. */
export function toRuns(line: string, b = false): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const m of line.matchAll(MARK)) {
    add(out, { s: line.slice(at, m.index), b, i: false });
    if (m[1] !== undefined) add(out, { s: m[1], b: true, i: true });
    else if (m[2] !== undefined) for (const r of toRuns(m[2], true)) add(out, r);
    else add(out, { s: m[3]!, b, i: true });
    at = m.index + m[0].length;
  }
  add(out, { s: line.slice(at), b, i: false });
  return out;
}

export const plain = (runs: readonly Run[]) => runs.map((r) => r.s).join("");

/** `mark` around the words, not around the spaces beside them. */
function wrap(s: string, mark: string): string {
  const words = s.trim();
  if (!words) return s;
  const from = s.indexOf(words);
  return s.slice(0, from) + mark + words + mark + s.slice(from + words.length);
}

function write(runs: readonly Run[]): string {
  let out = "";
  for (let k = 0; k < runs.length; ) {
    const b = runs[k]!.b;
    let part = "";
    for (; k < runs.length && runs[k]!.b === b; k++) part += runs[k]!.i ? wrap(runs[k]!.s, "*") : runs[k]!.s;
    out += b ? wrap(part, "**") : part;
  }
  return out;
}

interface Char {
  c: string;
  b: boolean;
  i: boolean;
}
const chars = (runs: readonly Run[]): Char[] => runs.flatMap((r) => [...r.s].map((c) => ({ c, b: r.b, i: r.i })));

/** Same words with the same marks; a mark on a space cannot be seen. */
function same(x: readonly Run[], y: readonly Run[]): boolean {
  const [a, b] = [chars(x), chars(y)];
  return a.length === b.length && a.every((p, k) => p.c === b[k]!.c && (!p.c.trim() || (p.b === b[k]!.b && p.i === b[k]!.i)));
}

/** Marks taken to the edges of the words they are in. */
function whole(runs: readonly Run[]): Run[] {
  const all = chars(runs);
  const out: Run[] = [];
  for (let k = 0; k < all.length; ) {
    let end = k + 1;
    if (all[k]!.c.trim()) while (end < all.length && all[end]!.c.trim()) end++;
    const word = all.slice(k, end);
    const [prev, next] = [all[k - 1], all[end]];
    const has = (f: "b" | "i") => (word[0]!.c.trim() ? word.some((x) => x[f]) : word[0]![f] && !!prev?.[f] && !!next?.[f]);
    add(out, { s: word.map((x) => x.c).join(""), b: has("b"), i: has("i") });
    k = end;
  }
  return out;
}

/**
 * Runs → a line of markdown. Markdown cannot say everything (italic on half a word): then the whole word gets the mark.
 * Stars the user typed stay stars, and are marks when the line is read again.
 */
export function fromRuns(runs: readonly Run[]): string {
  const text = plain(runs);
  if (!runs.some((r) => r.b || r.i)) return text;
  const s = write(runs);
  return text.includes("*") || same(toRuns(s), runs) ? s : write(whole(runs));
}

/** A text as an editor gives it back: the same marks, written one way. */
export const tidy = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => (l.includes("*") ? fromRuns(toRuns(l)) : l))
    .join("\n");

/** A place in a text: its line, and characters into it without the marks. */
export interface Place {
  line: number;
  col: number;
}

/** The characters [from, to) of a line, with their marks. */
function cut(line: string, from: number, to = Infinity): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const r of toRuns(line)) {
    add(out, { ...r, s: r.s.slice(Math.max(0, from - at), Math.max(0, to - at)) });
    at += r.s.length;
  }
  return out;
}

/** The text from `a` to `b`. */
export function between(text: string, a: Place, b: Place): string {
  const lines = text.split("\n").slice(a.line, b.line + 1);
  return lines.map((l, k) => fromRuns(cut(l, k ? 0 : a.col, k === lines.length - 1 ? b.col : Infinity))).join("\n");
}

/** `by` in place of what is from `a` to `b`; `at` = behind it. */
export function replaced(text: string, a: Place, b: Place, by: string): { text: string; at: Place } {
  const lines = text.split("\n");
  const added = by.split(/\r?\n/).map((l) => toRuns(l));
  const last = added.length - 1;
  const col = plain(added[last]!).length + (last ? 0 : a.col);
  added[0] = [...cut(lines[a.line] ?? "", 0, a.col), ...added[0]!];
  added[last] = [...added[last]!, ...cut(lines[b.line] ?? "", b.col)];
  lines.splice(a.line, b.line - a.line + 1, ...added.map(fromRuns));
  return { text: lines.join("\n"), at: { line: a.line + last, col } };
}
