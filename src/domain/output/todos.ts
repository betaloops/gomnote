/**
 * Action items ("## Việc cần làm": `- [ ] (<Tên>) <việc> [hh:mm:ss]`) in a summary: tick one,
 * and keep the ticks when the summary is regenerated. Pure, no I/O.
 */
import { norm } from "../lang/normalize.js";
import { t as tr } from "../../core/i18n/index.js";

const TODO_RE = /^(\s*[-*•]\s+)\[([ xX])\](\s+.*)$/;
const TS_RE = /\[(\d{1,2}:)?\d{1,2}:\d{2}\]/g;

export interface Todo {
  /** Position among the summary's action items (0-based), as the UI counts them. */
  index: number;
  /** Line number in the summary. */
  line: number;
  done: boolean;
  text: string;
}

export function listTodos(summary: string): Todo[] {
  const out: Todo[] = [];
  summary.split("\n").forEach((l, line) => {
    const m = TODO_RE.exec(l);
    if (m) out.push({ index: out.length, line, done: m[2] !== " ", text: m[3]!.trim() });
  });
  return out;
}

/** Identity of an item across regenerations: its words, without timestamps, case or diacritics. */
export function todoKey(text: string): string {
  return norm(text.replace(TS_RE, " "));
}

/**
 * Mark action item `index` done / not done. `text`: the item as shown; when lines moved meanwhile, the one with that text
 * is meant. Throws if there is no such item.
 */
export function setTodo(summary: string, index: number, done: boolean, text?: string): string {
  const all = listTodos(summary);
  const todo = text === undefined || all[index]?.text === text ? all[index] : all.find((x) => x.text === text);
  if (!todo) throw new Error(tr("Action item not found (did the notes just change?)."));
  const lines = summary.split("\n");
  lines[todo.line] = lines[todo.line]!.replace(
    TODO_RE,
    (_m, pre: string, _x: string, rest: string) => `${pre}[${done ? "x" : " "}]${rest}`,
  );
  return lines.join("\n");
}

/**
 * A regenerated summary takes over the ticks of the previous one: an item whose text is the same
 * (todoKey) is ticked again. An item the model rewrote loses its tick: `lost` counts those, so
 * the note can say so instead of silently dropping it.
 */
export function carryTodos(prev: string | null, next: string): { summary: string; checked: number; kept: number; lost: number } {
  const was = new Set((prev ? listTodos(prev) : []).filter((t) => t.done).map((t) => todoKey(t.text)));
  if (!was.size) return { summary: next, checked: 0, kept: 0, lost: 0 };
  let summary = next;
  const matched = new Set<string>();
  for (const t of listTodos(next)) {
    const k = todoKey(t.text);
    if (was.has(k) && !t.done) summary = setTodo(summary, t.index, true);
    if (was.has(k)) matched.add(k);
  }
  return { summary, checked: was.size, kept: matched.size, lost: was.size - matched.size };
}
