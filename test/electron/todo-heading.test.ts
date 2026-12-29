/** The window and main agree on which heading is the one of the action items (summary-edit.ts, renderer/app/todo-heading.ts). */
import { describe, expect, it } from "vitest";
import { todoHeading as main } from "../../src/domain/output/summary-edit.js";
import { isNoTodos as mainNoTodos, NOTE_WORDS } from "../../src/domain/prompts/language.js";
import { isNoTodos, todoHeading } from "../../src/electron/renderer/app/todo-heading.js";

const CASES: [string, string[], number][] = [
  ["Vietnamese", ["## Việc cần làm", "- [ ] a", "## X", "- b"], 0],
  ["English", ["## Action items", "- [x] a"], 0],
  ["without marks, not first", ["## X", "- b", "### Viec can lam", "- [ ] a"], 2],
  ["renamed", ["## Tuần này", "- [ ] a", "## X", "- b"], 0],
  ["renamed and empty", ["## This week", NOTE_WORDS.en.noTodos, "", "## X", "- b"], 0],
  ["another section has its name", ["## Tuần này", "- [ ] a", "## Việc cần làm sau", "- b"], 0],
  ["named, nothing under it", ["## X", "- b", "## Việc cần làm"], 2],
  ["a longer English heading is another one", ["## Action items from May", "- b"], -1],
  ["none", ["- a", "## X", "- b"], -1],
];

describe("the heading of the action items", () => {
  for (const [name, lines, at] of CASES)
    it(name, () => {
      expect(main(lines)).toBe(at);
      expect(todoHeading(lines)).toBe(at);
    });

  it("the line for an empty list", () => {
    for (const l of [NOTE_WORDS.vi.noTodos, NOTE_WORDS.en.noTodos, "- Không có việc", "- [ ] No action items."])
      expect(isNoTodos(l), l).toBe(mainNoTodos(l));
  });
});
