/**
 * Bold and italic in the summary and "My notes": markdown `**bold**`, `*italic*`, `***both***`, nothing else
 * (docs/design/notes.md "Bold and italic"). Pure, no I/O. The window has the same pattern (renderer/app/marks.ts); a test
 * compares the two.
 */

/** A single `*` counts only around whole words, so that "2*3*4" and "* point" stay as typed. */
const MARK = /\*\*\*([^*]+)\*\*\*|\*\*(?=\*?[^*])(.+?)\*\*(?!\*)|(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]*[^\s*])\*(?![\p{L}\p{N}*])/gu;

/** Marks → tags. `s` is one line, already escaped. */
export function marksHtml(s: string): string {
  return s.replace(MARK, (_m, both?: string, bold?: string, italic?: string) =>
    both !== undefined
      ? `<strong><em>${both}</em></strong>`
      : bold !== undefined
        ? `<strong>${marksHtml(bold)}</strong>`
        : `<em>${italic}</em>`,
  );
}

/** The words without the marks: for a model, for comparing. */
export function plainMarks(text: string): string {
  const line = (s: string): string =>
    s.replace(MARK, (_m, both?: string, bold?: string, italic?: string) => both ?? (bold !== undefined ? line(bold) : italic!));
  return text.includes("*") ? text.split("\n").map(line).join("\n") : text;
}
