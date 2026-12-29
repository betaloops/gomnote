/** Editing the summary line by line: only the line meant changes, timestamps and structure stay. */
import { describe, expect, it } from "vitest";
import { editSummary, lineOver, type SummaryEdit } from "../../src/domain/output/summary-edit.js";
import { listTodos, setTodo } from "../../src/domain/output/todos.js";

const S = [
  "## Việc cần làm",
  "- [ ] (Lan) Gửi báo giá [00:01:00]",
  "- [x] (Tôi) Đặt phòng [00:09:00]",
  "",
  "## Ngân sách",
  "- Chốt 50 triệu [00:01:30]",
  "- Còn thiếu báo giá",
  "",
  "## Lịch",
  "- Demo thứ 6 [00:08:40]",
].join("\n");
const L = S.split("\n");
const at = (line: number) => ({ line, was: L[line]! });
const run = (e: SummaryEdit, s = S) => editSummary(s, e).summary.split("\n");

describe("editSummary", () => {
  it("changes the words; the tick and the timestamp stay", () => {
    const r = run({ op: "text", ...at(2), text: "  (Tôi) Đặt\nphòng lớn " });
    expect(r[2]).toBe("- [x] (Tôi) Đặt phòng lớn [00:09:00]");
    expect(r.filter((_, i) => i !== 2)).toEqual(L.filter((_, i) => i !== 2));
    expect(run({ op: "text", ...at(5), text: "[ ] Chốt 60 triệu" })[5]).toBe("- Chốt 60 triệu [00:01:30]");
    expect(() => run({ op: "text", ...at(5), text: " \n " })).toThrow();
  });

  it("finds a line that moved, or was ticked meanwhile; never touches another one", () => {
    const moved = ["## Việc cần làm", "- [ ] Mới", ...L.slice(1)].join("\n");
    expect(run({ op: "text", ...at(1), text: "Gửi" }, moved)[2]).toBe("- [ ] Gửi [00:01:00]");
    expect(run({ op: "delete", ...at(1) }, setTodo(S, 0, true))).not.toContain("- [x] (Lan) Gửi báo giá [00:01:00]");
    expect(() => run({ op: "delete", line: 5, was: "- Chốt 40 triệu" })).toThrow();
    const twice = ["## A", "- x", "- y", "- y"].join("\n");
    expect(() => run({ op: "delete", line: 1, was: "- y" }, twice)).toThrow(); // which one?
    expect(() => run({ op: "delete", line: 0, was: L[0]! })).toThrow(); // a heading
  });

  it("adds a line of the same kind, without a tick or a time", () => {
    expect(run({ op: "below", ...at(2), text: "Mua nước" })[3]).toBe("- [ ] Mua nước");
    expect(run({ op: "below", ...at(5), text: "Đã duyệt" })[6]).toBe("- Đã duyệt");
    expect(run({ op: "todo", text: "Gọi khách" })[3]).toBe("- [ ] Gọi khách");
  });

  it("puts a line under the one above it, and back", () => {
    expect(run({ op: "text", ...at(6), text: "Còn thiếu báo giá", sub: true })[6]).toBe("  - Còn thiếu báo giá");
    expect(run({ op: "text", ...at(2), text: "(Tôi) Đặt phòng", sub: true })[2]).toBe("  - [x] (Tôi) Đặt phòng [00:09:00]");
    expect(run({ op: "below", ...at(5), text: "Đã duyệt", sub: true })[6]).toBe("  - Đã duyệt");
    expect(run({ op: "todo", text: "Gọi khách", sub: true })[3]).toBe("  - [ ] Gọi khách");
    // Nothing above to be under.
    expect(run({ op: "text", ...at(5), text: "Chốt", sub: true })[5]).toBe("- Chốt [00:01:30]");
    expect(run({ op: "todo", text: "A", sub: true }, "## Việc cần làm\n- Không có việc cụ thể.")[1]).toBe("- [ ] A");
    const s = "## X\n- a\n    - b\n    - c";
    expect(run({ op: "text", line: 2, was: "    - b", text: "b", sub: false }, s)[2]).toBe("- b");
    // Not said: the level stays.
    expect(run({ op: "text", line: 2, was: "    - b", text: "d" }, s)[2]).toBe("    - d");
    expect(run({ op: "below", line: 2, was: "    - b", text: "d" }, s)[3]).toBe("    - d");
  });

  it("an action list without items says so, and stops saying so", () => {
    let s = editSummary(S, { op: "delete", ...at(1) }).summary;
    s = editSummary(s, { op: "delete", line: 1, was: L[2]! }).summary;
    expect(s.split("\n").slice(0, 4)).toEqual(["## Việc cần làm", "- Không có việc cụ thể.", "", "## Ngân sách"]);
    s = editSummary(s, { op: "todo", text: "Gọi khách" }).summary;
    expect(s.split("\n").slice(0, 4)).toEqual(["## Việc cần làm", "- [ ] Gọi khách", "", "## Ngân sách"]);
    expect(run({ op: "todo", text: "A" }, "## X\n- y").slice(0, 2)).toEqual(["## Việc cần làm", "- [ ] A"]);
  });

  it("a section left empty goes with its heading", () => {
    const r = run({ op: "delete", ...at(9) });
    expect(r).toEqual(L.slice(0, 7));
  });

  it("what is under a line goes along: deleted, or turned into the other kind", () => {
    const s = ["## Việc cần làm", "- [ ] V", "", "## X", "- A [00:01:00]", "  - a1 [00:01:10]", "  - a2", "- B [00:05:00]"];
    const go = (op: "delete" | "convert", line: number, from = s) => run({ op, line, was: from[line]! }, from.join("\n"));
    expect(go("delete", 4)).toEqual([...s.slice(0, 4), s[7]]);
    expect(go("delete", 5)).toEqual([...s.slice(0, 5), ...s.slice(6)]);
    const todo = go("convert", 4);
    expect(todo).toEqual(["## Việc cần làm", "- [ ] V", "- [ ] A [00:01:00]", "  - a1 [00:01:10]", "  - a2", "", "## X", s[7]]);
    expect(go("convert", 2, todo)).toEqual(["## Việc cần làm", "- [ ] V", "", "## X", s[7], ...s.slice(4, 7)]);
    // Next to a point nearest in time: below all that is under it, not in between.
    const near = ["## Việc cần làm", "- [ ] V [00:01:09]", ...s.slice(2)];
    expect(go("convert", 1, near).slice(3)).toEqual(["## X", ...s.slice(4, 7), "- V [00:01:09]", s[7]]);
  });

  it("says which line a line is under", () => {
    const s = "## X\n- **A** [00:01:00]\n  - a1\n  - a2\n- B";
    expect(lineOver(s, { line: 3, was: "  - a2" })).toBe("**A**");
    expect(lineOver(s, { line: 4, was: "- B" })).toBeNull();
    expect(lineOver("## X\n  - a", { line: 1, was: "  - a" })).toBeNull();
  });

  it("an action item becomes a point beside what was said then; a point becomes the last action item", () => {
    const p = editSummary(S, { op: "convert", ...at(2) });
    expect(p.to).toBe("Lịch");
    expect(p.summary.split("\n").slice(-2)).toEqual(["- Demo thứ 6 [00:08:40]", "- (Tôi) Đặt phòng [00:09:00]"]);
    expect(listTodos(p.summary)).toHaveLength(1);
    const q = editSummary(S, { op: "convert", ...at(5) });
    expect(q.summary.split("\n").slice(1, 4)).toEqual([L[1], L[2], "- [ ] Chốt 50 triệu [00:01:30]"]);
    expect(q.summary).toContain("## Ngân sách\n- Còn thiếu báo giá");
    const only = editSummary("## Việc cần làm\n- [ ] A", { op: "convert", line: 1, was: "- [ ] A" });
    expect(only).toEqual({ summary: "## Việc cần làm\n- Không có việc cụ thể.\n\n## Khác\n- A", to: "Khác" });
  });
});

describe("move", () => {
  const to = (line: number, side: "before" | "after", s = L) => ({ line, was: s[line]!, side });

  it("within its list, both ways; a tick stays", () => {
    expect(run({ op: "move", ...at(1), to: to(2, "after") }).slice(1, 3)).toEqual([L[2], L[1]]);
    expect(run({ op: "move", ...at(2), to: to(1, "before") }).slice(1, 3)).toEqual([L[2], L[1]]);
  });

  it("onto itself or where it already is: nothing changes", () => {
    for (const t of [to(1, "before"), to(1, "after"), to(2, "before")]) expect(run({ op: "move", ...at(1), to: t })).toEqual(L);
  });

  it("to another section: takes the kind of its place, and says which section", () => {
    const p = editSummary(S, { op: "move", ...at(2), to: to(5, "after") });
    expect(p.summary.split("\n").slice(4, 7)).toEqual([
      "- Chốt 50 triệu [00:01:30]",
      "- (Tôi) Đặt phòng [00:09:00]",
      "- Còn thiếu báo giá",
    ]);
    expect(p.to).toBe("Ngân sách");
    const q = editSummary(S, { op: "move", ...at(5), to: to(1, "before") });
    expect(q.summary.split("\n")[1]).toBe("- [ ] Chốt 50 triệu [00:01:30]");
    expect(q.to).toBe("Việc cần làm");
  });

  it("the last line of a section takes its heading along; an emptied action list says so, and stops saying so", () => {
    const s = run({ op: "move", ...at(9), to: to(5, "before") });
    expect(s).not.toContain("## Lịch");
    expect(s).toContain("- Demo thứ 6 [00:08:40]");
    const one = ["## Việc cần làm", "- [ ] A", "", "## X", "- B"];
    const none = run({ op: "move", line: 1, was: one[1]!, to: to(4, "after", one) }, one.join("\n"));
    expect(none).toEqual(["## Việc cần làm", "- Không có việc cụ thể.", "", "## X", "- B", "- A"]);
    const back = run({ op: "move", line: 5, was: "- A", to: to(1, "after", none) }, none.join("\n"));
    expect(back).toEqual(one);
  });

  it("lines indented under it go along, and it takes the depth of its new place", () => {
    const s = ["## X", "- A", "  - a1", "  - a2", "- B", "- C", "  - c1"];
    const go = (i: number, t: number, side: "before" | "after") =>
      run({ op: "move", line: i, was: s[i]!, to: to(t, side, s) }, s.join("\n"));
    expect(go(1, 4, "after")).toEqual(["## X", "- B", "- A", "  - a1", "  - a2", "- C", "  - c1"]);
    expect(go(4, 1, "after")).toEqual(["## X", "- A", "  - a1", "  - a2", "- B", "- C", "  - c1"]);
    expect(go(1, 6, "before")).toEqual(["## X", "- B", "- C", "  - A", "    - a1", "    - a2", "  - c1"]);
    expect(go(1, 2, "after")).toEqual(s); // under itself
  });

  it("a target that is gone: an error, nothing moved", () => {
    expect(() => editSummary(S, { op: "move", ...at(1), to: { line: 2, was: "- khác", side: "after" } })).toThrow();
  });
});

describe("headings", () => {
  const rename = (line: number, text: string, s = S) => editSummary(s, { op: "heading", line, was: s.split("\n")[line]!, text }).summary;

  it("only its words change, as one line of plain text", () => {
    expect(rename(4, " ## **Tiền**\n quý 1 ").split("\n")).toEqual(L.map((l, i) => (i === 4 ? "## Tiền quý 1" : l)));
    expect(() => rename(4, " # ")).toThrow();
    // A list line is not a heading, nor the other way round.
    expect(() => rename(5, "x")).toThrow();
    expect(() => run({ op: "text", ...at(4), text: "x" })).toThrow();
  });

  it("action items under another name are still the action items", () => {
    const s = rename(0, "Team phải làm");
    expect(run({ op: "todo", text: "Gọi khách" }, s).slice(0, 4)).toEqual(["## Team phải làm", L[1], L[2], "- [ ] Gọi khách"]);
    expect(editSummary(s, { op: "convert", ...at(6) }).to).toBe("Team phải làm");
    const one = editSummary(s, { op: "delete", ...at(1) }).summary;
    const none = editSummary(one, { op: "delete", line: 1, was: L[2]! }).summary;
    expect(none.split("\n").slice(0, 2)).toEqual(["## Team phải làm", "- Không có việc cụ thể."]);
    expect(run({ op: "todo", text: "Gọi khách" }, none).slice(0, 2)).toEqual(["## Team phải làm", "- [ ] Gọi khách"]);
  });

  it("a section renamed like the action items does not take their place", () => {
    const s = rename(4, "Việc cần làm tuần sau", rename(0, "Team phải làm"));
    expect(run({ op: "todo", text: "Gọi khách" }, s)[3]).toBe("- [ ] Gọi khách");
  });
});

describe("setTodo with the item's words", () => {
  it("ticks the item meant after lines moved", () => {
    const s = editSummary(S, { op: "delete", ...at(1) }).summary;
    expect(setTodo(s, 1, false, "(Tôi) Đặt phòng [00:09:00]")).toContain("- [ ] (Tôi) Đặt phòng");
    expect(() => setTodo(s, 0, true, "(Lan) Gửi báo giá [00:01:00]")).toThrow();
  });
});
