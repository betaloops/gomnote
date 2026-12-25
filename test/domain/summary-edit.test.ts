/** Editing the summary line by line: only the line meant changes, timestamps and structure stay. */
import { describe, expect, it } from "vitest";
import { editSummary, type SummaryEdit } from "../../src/domain/output/summary-edit.js";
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

describe("setTodo with the item's words", () => {
  it("ticks the item meant after lines moved", () => {
    const s = editSummary(S, { op: "delete", ...at(1) }).summary;
    expect(setTodo(s, 1, false, "(Tôi) Đặt phòng [00:09:00]")).toContain("- [ ] (Tôi) Đặt phòng");
    expect(() => setTodo(s, 0, true, "(Lan) Gửi báo giá [00:01:00]")).toThrow();
  });
});
