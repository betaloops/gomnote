/**
 * Which heading of the summary is the one of the action items: as domain/output/summary-edit.ts todoHeading, for the window
 * (test/electron/todo-heading.test.ts compares the two). Pure, no page.
 */

const HEADING = /^#{1,4}\s+(.*)$/;
/** The names it is written with (domain/prompts/language.ts isTodoHeading): notes are Vietnamese or English. */
const NAMED = /^(?:vi[eệ]c c[aầ]n l[aà]m|action items$)/iu;
/** Stands for an empty list (isNoTodos): not a line of the user's. */
const NO_TODOS = /^\s*- (?:Không có việc cụ thể|No action items)\.\s*$/;
const TODO = /^\s*[-*•]\s+\[[ xX]\]\s+/;

export const headingText = (l: string): string | null => HEADING.exec(l)?.[1] ?? null;
export const isNoTodos = (l: string): boolean => NO_TODOS.test(l);

/** Its line, -1 = none. Renamed by the user: the first heading with an action item, or the line for an empty list, under it. */
export function todoHeading(lines: readonly string[]): number {
  const heads = lines.flatMap((l, i) => (headingText(l) === null ? [] : [i]));
  const named = heads.filter((h) => NAMED.test(headingText(lines[h]!)!.trim()));
  const full = (h: number) => {
    for (let i = h + 1; i < lines.length && headingText(lines[i]!) === null; i++)
      if (TODO.test(lines[i]!) || isNoTodos(lines[i]!)) return true;
    return false;
  };
  return named.find(full) ?? heads.find(full) ?? named[0] ?? -1;
}
