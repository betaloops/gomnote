/**
 * Bullets in "My notes" as text (docs/design/notes.md "Bullets"): a line that starts with "- ", two spaces before it for each
 * level. Pure, no page.
 */

const BULLET = /^(\s*)[-*•]\s+/;
/** Levels below the first. */
const MAX_DEPTH = 4;
const STEP = "  ";

/** What makes line `l` a bullet, as it is written; "" = a plain line. */
export const bulletOf = (l: string): string => BULLET.exec(l)?.[0] ?? "";

/** How deep a bullet is: 0 = the first level. A plain line is 0 too. */
export const depthOf = (l: string): number =>
  Math.min(MAX_DEPTH, Math.floor((BULLET.exec(l)?.[1] ?? "").replace(/\t/g, STEP).length / STEP.length));

const at = (l: string, depth: number) => STEP.repeat(depth) + l.trimStart();

/**
 * Tab (`by` 1) or Shift+Tab (-1) on lines [from, to]: plain ↔ bullet ↔ one level deeper. The bullets under the last line go
 * along. A bullet is at most one level below the line above it. Null = nothing to change.
 */
export function indentLines(lines: readonly string[], from: number, to: number, by: 1 | -1): string[] | null {
  const out = [...lines];
  let end = to + 1;
  while (bulletOf(lines[to]!) && end < lines.length && bulletOf(lines[end]!) && depthOf(lines[end]!) > depthOf(lines[to]!)) end++;
  let first = true;
  for (let n = from; n < end; n++) {
    const l = lines[n]!;
    // Empty lines between others stay; alone, one becomes a bullet to write in.
    if (!l.trim() && from !== to) continue;
    const mark = bulletOf(l);
    if (by > 0) {
      const max = n ? Math.min(MAX_DEPTH, depthOf(out[n - 1]!) + 1) : 0;
      out[n] = mark ? at(l, Math.max(depthOf(l), Math.min(depthOf(l) + 1, max))) : `- ${l.trimStart()}`;
    } else if (mark) out[n] = depthOf(l) ? at(l, depthOf(l) - 1) : l.slice(mark.length);
    // The first line cannot go deeper: the others stay with it.
    if (first && out[n] === l && by > 0) return null;
    first = false;
  }
  return out.some((l, n) => l !== lines[n]) ? out : null;
}
