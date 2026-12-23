/**
 * The summary as data (domain/summarize/note.ts): the rules on what the model returned, and the markdown written
 * from it. The cases are form errors seen in model output, checked on fields.
 */
import { describe, expect, it } from "vitest";
import { applyRules, parseTime, renderNote, SummaryOutput } from "../../src/domain/summarize/note.js";

const todo = (owner: string, task: string, time = "") => ({ owner, task, time });
const pt = (text: string, time = "") => ({ text, time });
const out = (
  o: Partial<{ title: string; todos: ReturnType<typeof todo>[]; sections: { heading: string; points: ReturnType<typeof pt>[] }[] }>,
) => ({
  title: "",
  todos: [],
  sections: [],
  ...o,
});

describe("parseTime", () => {
  it("hh:mm:ss, mm:ss, a range's start; past the end of the meeting = none", () => {
    expect(parseTime("00:01:57")).toBe(117);
    expect(parseTime("[01:57]")).toBe(117);
    expect(parseTime("00:01:57–00:02:06")).toBe(117);
    expect(parseTime("")).toBeNull();
    expect(parseTime("00:20:00", 600)).toBeNull();
    expect(parseTime("00:10:03", 600)).toBe(603); // 5s grace
  });
});

describe("applyRules", () => {
  it("title: no label, quotes, bold or final dot; empty = none", () => {
    expect(applyRules(out({ title: '**TIÊU ĐỀ:** "Dự án ABC: ngân sách."' })).title).toBe("Dự án ABC: ngân sách");
    expect(applyRules(out({ title: "  " })).title).toBeNull();
  });

  it("owner: a pronoun or (không rõ) names nobody; a name stays, is not repeated in the task, and keeps no brackets", () => {
    const n = applyRules(
      out({
        todos: [
          todo("Em", "xoá hết file chứa key"),
          todo("**Mình**:", "rotate lại key trial"),
          todo("(không rõ)", "gửi file cho chị Lan"),
          todo("", "Em gửi file"),
          todo("", "(không rõ) gửi slide"),
          todo("", "Anh Tiến kiểm tra log"),
          todo("Kiên", "Kiên liệt kê key"),
          todo("(Nam)", "(Nam) gửi báo cáo"),
        ],
      }),
    );
    expect(n.todos.map((x) => [x.owner, x.text])).toEqual([
      ["", "xoá hết file chứa key"],
      ["", "rotate lại key trial"],
      ["", "gửi file cho chị Lan"],
      ["", "Gửi file"],
      ["", "Gửi slide"],
      ["", "Anh Tiến kiểm tra log"],
      ["Kiên", "Liệt kê key"],
      ["Nam", "Gửi báo cáo"],
    ]);
  });

  it("text: timestamps written into it move to the time field (round brackets, ranges, leading), list marks go", () => {
    const n = applyRules(
      out({
        todos: [todo("", "- [ ] Thay nền (00:01:57–00:02:06)")],
        sections: [
          {
            heading: "## ## Video",
            points: [pt("[00:00:47] Chấp nhận chỉnh sửa [00:00:47] [00:00:47]"), pt("Góc quay", "00:04:39"), pt("Cắt gọn.   (00:00:24)")],
          },
        ],
      }),
    );
    expect(n.todos).toEqual([{ owner: "", text: "Thay nền", t: 117 }]);
    expect(n.sections).toEqual([
      {
        heading: "Video",
        points: [
          { text: "Chấp nhận chỉnh sửa", t: 47 },
          { text: "Góc quay", t: 279 },
          { text: "Cắt gọn.", t: 24 },
        ],
      },
    ]);
  });

  it("drops '(hạn: không rõ)', a point that only repeats a task, an empty section; merges a repeated heading", () => {
    const n = applyRules(
      out({
        todos: [todo("Vy", "Review CV Hồ Chí Minh (hạn: không rõ)", "00:02:29"), todo("Vy", "Review CV Hồ Chí Minh")],
        sections: [
          { heading: "Nhân sự", points: [pt("Pending nhiều CV Hồ Chí Minh", "00:02:29")] },
          { heading: "Vấn đề và yêu cầu", points: [pt("Vy: Review CV Hồ Chí Minh", "00:02:29"), pt("Review CV Hồ Chí Minh")] },
          { heading: "nhân sự", points: [pt("Thiếu người ca đêm")] },
        ],
      }),
    );
    expect(n.todos).toEqual([{ owner: "Vy", text: "Review CV Hồ Chí Minh", t: 149 }]);
    expect(n.sections).toEqual([
      {
        heading: "Nhân sự",
        points: [
          { text: "Pending nhiều CV Hồ Chí Minh", t: 149 },
          { text: "Thiếu người ca đêm", t: null },
        ],
      },
    ]);
  });

  it("a section named like the action list joins the list", () => {
    const n = applyRules(out({ sections: [{ heading: "Việc cần làm", points: [pt("Gửi bản final", "00:09:00")] }] }));
    expect(n.todos).toEqual([{ owner: "", text: "Gửi bản final", t: 540 }]);
    expect(n.sections).toEqual([]);
  });

  it("a time past the end of the transcript is dropped, the idea kept", () => {
    const n = applyRules(out({ todos: [todo("", "Gửi báo cáo", "01:30:00")] }), { duration: 600 });
    expect(n.todos).toEqual([{ owner: "", text: "Gửi báo cáo", t: null }]);
  });
});

describe("renderNote", () => {
  it("the form the app reads: action list first, then the sections", () => {
    const md = renderNote(
      applyRules(
        out({
          todos: [todo("Nam", "gửi báo cáo SLA", "00:00:01"), todo("", "Chốt lịch quay")],
          sections: [{ heading: "Ngân sách", points: [pt("Giữ budget", "00:00:01"), pt("SLA đang thấp")] }],
        }),
      ),
    );
    expect(md).toBe(
      "## Việc cần làm\n- [ ] (Nam) gửi báo cáo SLA [00:00:01]\n- [ ] Chốt lịch quay\n\n## Ngân sách\n- Giữ budget [00:00:01]\n- SLA đang thấp",
    );
  });
  it("no task: one plain line, not a checkbox", () => {
    expect(renderNote(applyRules(out({})))).toBe("## Việc cần làm\n- Không có việc cụ thể.");
  });
});

describe("SummaryOutput", () => {
  it("refuses a reply of the wrong shape", () => {
    expect(SummaryOutput.safeParse({ title: "A", todos: [{ task: "x" }], sections: [] }).success).toBe(false);
    expect(SummaryOutput.safeParse(out({ title: "A" })).success).toBe(true);
  });
});
