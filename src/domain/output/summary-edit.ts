/**
 * The user edits the summary one line at a time (docs/design/notes.md "Editing the summary"): change the words of a line,
 * delete it, add one, move it, put it under the line above, turn a point into an action item or back; and the words of a heading.
 * Timestamps are not edited. Pure, no I/O.
 */
import { t as tr } from "../../core/i18n/index.js";
import { plainMarks } from "./marks.js";
import { isNoTodos, isTodoHeading, NOTE_WORDS, noteLanguage, type NoteWords } from "../prompts/language.js";

/** `line`: its number in the summary; `was`: the whole line as the window shows it, so an edit never lands on another one. `sub`: under the
 * line above, or not any more; not given = as it is. Two levels, as the page and the PDF show. */
export type SummaryEdit =
  | { op: "text"; line: number; was: string; text: string; sub?: boolean }
  /** The words of a heading ("## …"), plain text. */
  | { op: "heading"; line: number; was: string; text: string }
  /** With the lines under it. */
  | { op: "delete"; line: number; was: string }
  /** A new line of the same kind below it. */
  | { op: "below"; line: number; was: string; text: string; sub?: boolean }
  /** Action item ↔ plain point. */
  | { op: "convert"; line: number; was: string }
  /** To another place, next to line `to` and of its kind: a point put among the action items becomes one, and back. */
  | { op: "move"; line: number; was: string; to: { line: number; was: string; side: "before" | "after" } }
  /** A new action item, last in the list. */
  | { op: "todo"; text: string; sub?: boolean };

const ITEM_RE = /^(\s*[-*•]\s+)(\[[ xX]\]\s+)?(.*)$/;
const HEADING_RE = /^#{1,4}\s+(.*)$/;
const TS_RE = /\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/g;
const TEXT_MAX = 2000;
const HEADING_MAX = 200;

/** One line of plain words: typed text cannot start a heading, a checkbox or a second line. */
function clean(text: string): string {
  const s = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:\[[ xX]\]\s*)+/, "")
    .slice(0, TEXT_MAX)
    .trim();
  if (!s) throw new Error(tr("The line is empty."));
  return s;
}

const untick = (l: string) => l.replace(/^(\s*[-*•]\s+)\[[xX]\]/, "$1[ ]").trimEnd();
const isItem = (l: string) => ITEM_RE.test(l);
const isTodo = (l: string) => !!ITEM_RE.exec(l)?.[2];

/** A list line taken apart: its words without the timestamps, and those in seconds. */
export interface SummaryLine {
  todo: boolean;
  text: string;
  times: number[];
}

/** Null = not a list line. */
export function summaryLine(raw: string): SummaryLine | null {
  const m = ITEM_RE.exec(raw);
  if (!m) return null;
  return { todo: !!m[2], text: m[3]!.replace(TS_RE, "").replace(/\s+/g, " ").trim(), times: seconds(m[3]!) };
}

/** The line meant by an edit or a question about it, as it is now. Throws when it is no longer there. */
export function lineIn(summary: string, e: { line: number; was: string }): string {
  const lines = summary.split("\n").map((l) => l.replace(/\r$/, ""));
  return lines[find(lines, e)]!;
}

/** The words of the line that line `e` is under; null = it is under none. */
export function lineOver(summary: string, e: { line: number; was: string }): string | null {
  const lines = summary.split("\n").map((l) => l.replace(/\r$/, ""));
  let i = find(lines, e);
  const own = indent(lines[i]!).length;
  while (own && isItem(lines[i]!) && indent(lines[i]!).length >= own) i--;
  return (own && summaryLine(lines[i]!)?.text) || null;
}

/** The line meant: where it was, or the only one like it when lines moved. A tick changed meanwhile does not matter. */
function find(lines: string[], e: { line: number; was: string }, kind: (l: string) => boolean = isItem): number {
  const same = (l: string | undefined) => l !== undefined && kind(l) && untick(l) === untick(e.was);
  if (same(lines[e.line])) return e.line;
  const hits = lines.flatMap((l, i) => (same(l) ? [i] : []));
  if (hits.length !== 1) throw new Error(tr("This line has changed meanwhile. Copy your text and edit the line again."));
  return hits[0]!;
}

/** Lines [from, to) under the heading at `h`. */
function section(lines: string[], h: number): { from: number; to: number } {
  let to = h + 1;
  while (to < lines.length && !HEADING_RE.test(lines[to]!)) to++;
  return { from: h + 1, to };
}

const isHeading = (l: string) => HEADING_RE.test(l);

/**
 * The heading of the action items, -1 = none. The user may have renamed it: then it is the first one with an action item, or
 * the line for an empty list, under it. The window finds it the same way (renderer/app/todo-heading.ts; a test compares them).
 */
export function todoHeading(lines: string[]): number {
  const heads = lines.flatMap((l, i) => (isHeading(l) ? [i] : []));
  const named = heads.filter((h) => isTodoHeading(HEADING_RE.exec(lines[h]!)![1]!));
  const full = (h: number) => {
    const { from, to } = section(lines, h);
    return lines.slice(from, to).some((l) => isTodo(l) || isNoTodos(l));
  };
  return named.find(full) ?? heads.find(full) ?? named[0] ?? -1;
}

/** What code writes into this summary, in the language it is in. */
const wordsOf = (lines: string[]): NoteWords => NOTE_WORDS[noteLanguage(lines.join("\n"))];

/** Below the last line with text of the section. */
function endOf(lines: string[], h: number): number {
  let { from, to } = section(lines, h);
  while (to > from && !lines[to - 1]!.trim()) to--;
  return to;
}

/** `under`: the lines indented under it. */
function addTodo(lines: string[], text: string, sub?: boolean, under: string[] = []): void {
  let h = todoHeading(lines);
  if (h < 0) {
    lines.unshift(`## ${wordsOf(lines).todos}`, "");
    h = 0;
  }
  const { from, to } = section(lines, h);
  const none = lines.findIndex((l, i) => i >= from && i < to && isNoTodos(l));
  if (none >= 0) lines.splice(none, 1);
  const at = endOf(lines, h);
  lines.splice(at, 0, `${level(lines, at, "- ", sub)}[ ] ${text}`, ...under);
}

/** Take line `i` (and those up to `count`) out. An action list left empty says so again; another section left empty goes with its heading. */
function remove(lines: string[], i: number, count = 1): void {
  // Before the lines go: they may be what tells which list it is.
  const list = todoHeading(lines);
  lines.splice(i, count);
  let h = i - 1;
  while (h >= 0 && !HEADING_RE.test(lines[h]!)) h--;
  if (h < 0) return;
  const { from, to } = section(lines, h);
  if (lines.slice(from, to).some((l) => l.trim())) return;
  if (h === list) lines.splice(from, 0, wordsOf(lines).noTodos);
  else lines.splice(h, to - h);
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
}

const seconds = (l: string): number[] => [...l.matchAll(TS_RE)].map((m) => Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]));

/**
 * A plain point goes below the point nearest in time (the same stretch of the meeting) and what is under that, else to the
 * end. Returns its section.
 */
function addPoint(lines: string[], text: string, under: string[] = []): string {
  const t = seconds(text)[0];
  const list = todoHeading(lines);
  const own = list < 0 ? { from: 0, to: 0 } : section(lines, list);
  let best: { i: number; far: number } | null = null;
  lines.forEach((l, i) => {
    if ((i >= own.from && i < own.to) || !isItem(l) || isTodo(l) || t === undefined) return;
    for (const s of seconds(l)) if (!best || Math.abs(s - t) < best.far) best = { i, far: Math.abs(s - t) };
  });
  const near = best as { i: number } | null;
  let at = -1;
  if (near) {
    let top = near.i;
    while (indent(lines[top]!) && isItem(lines[top - 1] ?? "")) top--;
    at = blockEnd(lines, top);
  }
  if (at < 0) {
    let h = lines.length - 1;
    while (h >= 0 && (h === list || !HEADING_RE.test(lines[h]!))) h--;
    if (h < 0) {
      lines.push("", `## ${wordsOf(lines).other}`);
      h = lines.length - 1;
    }
    at = endOf(lines, h);
  }
  lines.splice(at, 0, `- ${text}`, ...under);
  return headingOf(lines, at);
}

/** The heading line `i` is under; "" = none. */
function headingOf(lines: string[], i: number): string {
  for (let h = i; h >= 0; h--) {
    const m = HEADING_RE.exec(lines[h]!);
    if (m) return m[1]!;
  }
  return "";
}

const indent = (l: string) => /^\s*/.exec(l)![0];

/** `bullet` for line `i`, under the line above it or not. There is no list line above: it cannot be under one. */
function level(lines: string[], i: number, bullet: string, sub: boolean | undefined): string {
  const is = indent(bullet).length >= 2;
  if (sub === undefined || sub === is || (sub && !isItem(lines[i - 1] ?? ""))) return bullet;
  return (sub ? "  " : "") + bullet.trimStart();
}

/** End of line `i` with the lines indented under it. */
function blockEnd(lines: string[], i: number): number {
  let to = i + 1;
  while (to < lines.length && isItem(lines[to]!) && indent(lines[to]!).length > indent(lines[i]!).length) to++;
  return to;
}

/** Line `i` and what is indented under it, next to line `j`. Returns the section it went to when that is another one. */
function move(lines: string[], i: number, j: number, side: "before" | "after"): string | undefined {
  const end = blockEnd(lines, i);
  if (j >= i && j < end) return undefined;
  const [from, to] = [headingOf(lines, i), headingOf(lines, j)];
  const target = lines[j]!;
  const todo = isTodo(target) || isNoTodos(target);
  const moved = lines.slice(i, end).map((l, k) => {
    const [, bullet, box, rest] = ITEM_RE.exec(l)!;
    // The line takes the kind of its new place; what is under it only loses its boxes among plain points.
    const mark = todo ? (box ?? (k ? "" : "[ ] ")) : "";
    return `${indent(target)}${bullet!.slice(indent(lines[i]!).length)}${mark}${rest}`;
  });
  const at = side === "before" ? j : blockEnd(lines, j);
  lines.splice(at, 0, ...moved);
  remove(lines, at <= i ? i + moved.length : i, moved.length);
  if (todo) {
    const none = lines.findIndex(isNoTodos);
    const { from: a, to: b } = section(lines, todoHeading(lines));
    if (none >= a && none < b) lines.splice(none, 1);
  }
  return from === to ? undefined : to;
}

/** The summary after `e`. `to`: the section a converted or moved line went to. Throws when the line is no longer there. */
export function editSummary(summary: string, e: SummaryEdit): { summary: string; to?: string } {
  const lines = summary.split("\n").map((l) => l.replace(/\r$/, ""));
  const done = (to?: string) => ({ summary: lines.join("\n"), ...(to === undefined ? {} : { to }) });
  if (e.op === "todo") {
    addTodo(lines, clean(e.text), e.sub);
    return done();
  }
  if (e.op === "heading") {
    const i = find(lines, e, isHeading);
    const text = clean(plainMarks(e.text).replace(/^[\s#]+/, ""))
      .slice(0, HEADING_MAX)
      .trim();
    lines[i] = `${/^#+/.exec(lines[i]!)![0]} ${text}`;
    return done();
  }
  const i = find(lines, e);
  const [, bullet, box = "", rest] = ITEM_RE.exec(lines[i]!) as unknown as [string, string, string | undefined, string];
  switch (e.op) {
    case "text": {
      // Its timestamps stay, at the end of the line, where the notes have them.
      const stamps = rest.match(TS_RE) ?? [];
      lines[i] = `${level(lines, i, bullet, e.sub)}${box}${[clean(e.text), ...stamps].join(" ")}`;
      return done();
    }
    case "below":
      lines.splice(i + 1, 0, `${level(lines, i + 1, bullet, e.sub)}${box ? "[ ] " : ""}${clean(e.text)}`);
      return done();
    // What is under a line explains that line: it goes along, or it would explain the one above.
    case "delete":
      remove(lines, i, blockEnd(lines, i) - i);
      return done();
    case "convert": {
      const end = blockEnd(lines, i);
      const under = lines.slice(i + 1, end).map((l) => {
        const [, b, x = "", r] = ITEM_RE.exec(l) as unknown as [string, string, string | undefined, string];
        return `  ${b.trimStart()}${box ? "" : x}${r}`;
      });
      remove(lines, i, end - i);
      if (box) return done(addPoint(lines, rest.trim(), under));
      addTodo(lines, rest.trim(), false, under);
      return done(headingOf(lines, todoHeading(lines)));
    }
    case "move":
      return done(move(lines, i, find(lines, e.to), e.to.side));
  }
}
