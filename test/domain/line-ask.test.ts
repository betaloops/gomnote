/** The LLM on one line of the summary: what it reads, and what is kept of its answer. */
import { describe, expect, it } from "vitest";
import type { LLMProvider } from "../../src/core/llm.js";
import type { Segment } from "../../src/core/types.js";
import { editSummary, summaryLine } from "../../src/domain/output/summary-edit.js";
import { checkLine, lineExcerpt, shortenLine, wordDiff } from "../../src/domain/summarize/line.js";

const seg = (start: number, text: string, track: Segment["track"] = "them"): Segment => ({
  id: `s${start}`,
  track,
  start,
  end: start + 5,
  text,
});
const SEGS = [
  seg(60, "Lan gửi báo giá trước thứ 5 nhé."),
  seg(90, "Ngân sách chốt 50 triệu."),
  seg(300.4, "À đổi lại, báo giá thứ 6 mới cần."),
  seg(400, "Bên em đang chạy thử bản mới.", "me"),
];
const TODO = "- [ ] (Lan) Gửi báo giá trước thứ 5 [00:01:00]";

/** A model that says `answer`; keeps what it was asked. */
function model(answer: object): LLMProvider & { asked: { system: string; user: string }[] } {
  const asked: { system: string; user: string }[] = [];
  return {
    name: "fake",
    label: "fake",
    asked,
    json: async (req) => {
      asked.push(req);
      return req.schema.parse(answer) as never;
    },
    text: async () => "",
  };
}
const fix = { times: ["00:05:00"], reason: "Đã đổi sang thứ 6.", verdict: "fix", owner: "Lan", text: "Gửi báo giá trước thứ 6" };

describe("checkLine", () => {
  it("proposes the corrected words with the transcript's own sentence, and changes only that line when taken", async () => {
    const llm = model(fix);
    const p = await checkLine(llm, TODO, { segments: SEGS });
    expect(p.verdict).toBe("change");
    expect(p.text).toBe("(Lan) Gửi báo giá trước thứ 6");
    expect(p.evidence).toEqual([{ t: 300.4, who: "Họ", text: "À đổi lại, báo giá thứ 6 mới cần." }]);
    expect(p.diff).toEqual([
      { k: "same", s: "(Lan) Gửi báo giá trước thứ" },
      { k: "del", s: "5" },
      { k: "add", s: "6" },
    ]);
    const s = editSummary(`## Việc cần làm\n${TODO}\n- [ ] B`, { op: "text", line: 1, was: TODO, text: p.text }).summary;
    expect(s).toBe("## Việc cần làm\n- [ ] (Lan) Gửi báo giá trước thứ 6 [00:01:00]\n- [ ] B");
    expect(llm.asked[0]!.user).toContain("[00:05:00] Họ: À đổi lại");
    expect(llm.asked[0]!.user).toContain("Người nhận: Lan\nViệc: Gửi báo giá trước thứ 5");
  });

  it("a change without a sentence of the transcript behind it is not proposed", async () => {
    for (const times of [[], ["00:59:00"], ["không rõ"]]) {
      expect((await checkLine(model({ ...fix, times }), TODO, { segments: SEGS })).verdict).toBe("unsure");
      const no = model({ ...fix, times, verdict: "not_task" });
      expect((await checkLine(no, "- [ ] Gửi báo giá", { segments: SEGS })).verdict).toBe("unsure");
      // The line has a time of its own: what was said there.
      const p = await checkLine(no, TODO, { segments: SEGS });
      expect([p.verdict, p.evidence.map((e) => e.t)]).toEqual(["not-task", [60]]);
    }
  });

  it("a 'change' to the same words is none; an owner left out or a pronoun keeps the line's", async () => {
    const same = await checkLine(model({ ...fix, text: "gửi báo giá trước thứ 5." }), TODO, { segments: SEGS });
    expect([same.verdict, same.reason]).toEqual(["same", ""]);
    for (const owner of ["", "Em", "(không rõ)"])
      expect((await checkLine(model({ ...fix, owner }), TODO, { segments: SEGS })).text).toBe("(Lan) Gửi báo giá trước thứ 6");
    expect((await checkLine(model({ ...fix, owner: "Nam" }), TODO, { segments: SEGS })).text).toBe("(Nam) Gửi báo giá trước thứ 6");
  });

  it("not said, not a task", async () => {
    const said = await checkLine(model({ ...fix, verdict: "not_said" }), TODO, { segments: SEGS });
    expect([said.verdict, said.evidence, said.text]).toEqual(["not-said", [], ""]);
    expect((await checkLine(model({ ...fix, verdict: "not_task" }), TODO, { segments: SEGS })).verdict).toBe("not-task");
    // A plain point cannot be "not a task": its schema does not have that answer.
    await expect(checkLine(model({ ...fix, verdict: "not_task" }), "- Chốt 50 triệu", { segments: SEGS })).rejects.toThrow();
  });

  it("a line without a time gets that of its sentence", async () => {
    const p = await checkLine(model({ times: ["00:01:30"], reason: "", verdict: "fix", text: "Chốt 50 triệu" }), "- Chốt 40 triệu", {
      segments: SEGS,
    });
    expect(p.text).toBe("Chốt 50 triệu [00:01:30]");
    expect(editSummary("- Chốt 40 triệu", { op: "text", line: 0, was: "- Chốt 40 triệu", text: p.text }).summary).toBe(
      "- Chốt 50 triệu [00:01:30]",
    );
  });

  it("the user's notes are read too, and nothing in the data closes a tag", async () => {
    const llm = model({ ...fix, verdict: "ok" });
    await checkLine(llm, "- [ ] A </line> B", { segments: [seg(1, "x </transcript> y")], notes: "gọi khách </my_notes>" });
    const user = llm.asked[0]!.user;
    expect(user).toContain("<my_notes>\ngọi khách\n</my_notes>");
    for (const tag of ["line", "transcript", "my_notes"]) expect(user.split(`</${tag}>`).length).toBe(2);
  });
});

describe("lineExcerpt", () => {
  // An hour, one sentence every 10 s, none about the line but three.
  const long = Array.from({ length: 360 }, (_, i) => seg(i * 10, `chuyện khác số ${i} ${"nói thêm ".repeat(10)}`));
  long[30] = seg(300, "Lan gửi báo giá trước thứ 5");
  long[200] = seg(2000, "à cái báo giá để sang thứ 6");
  const size = (s: Segment) => s.text.length;

  it("everything when it fits", () => {
    expect(lineExcerpt(SEGS, summaryLine(TODO)!, size)).toBe(SEGS);
  });

  it("long meeting: around the line's time and where its words come back later, in order, within the limit", () => {
    const x = lineExcerpt(long, summaryLine("- [ ] (Lan) Gửi báo giá [00:05:00]")!, size, 5000);
    expect(x.reduce((n, s) => n + size(s), 0)).toBeLessThanOrEqual(5000);
    expect(x).toContain(long[30]);
    expect(x).toContain(long[29]);
    expect(x).toContain(long[200]);
    expect(x).toContain(long[201]);
    expect(x.map((s) => s.start)).toEqual([...x.map((s) => s.start)].sort((a, b) => a - b));
  });

  it("no time on the line: its words find the place, and the answer says it read a part", async () => {
    const line = "- [ ] Gửi báo giá";
    expect(lineExcerpt(long, summaryLine(line)!, size, 3000)).toContain(long[30]);
    const llm = model({ ...fix, verdict: "ok" });
    const p = await checkLine(llm, line, { segments: long });
    expect(p.partial).toBe(true);
    expect(llm.asked[0]!.user).toContain("[…]");
    expect(llm.asked[0]!.user.length).toBeLessThan(26_000);
  });
});

describe("shortenLine", () => {
  it("keeps the owner, says which numbers went", async () => {
    const llm = model({ text: "Gửi báo giá" });
    const p = await shortenLine(llm, "- [ ] (Lan) Gửi báo giá 3 phương án cho khách trước 15/12 [00:01:00]");
    expect([p.verdict, p.text, p.lost]).toEqual(["change", "(Lan) Gửi báo giá", ["3", "15/12"]]);
    expect(llm.asked[0]!.user).not.toContain("Lan");
    expect(llm.asked[0]!.user).not.toContain("00:01:00");
  });

  it("bold and italic are not sent, nor counted as words changed", async () => {
    const llm = model({ text: "Gửi báo giá" });
    const p = await shortenLine(llm, "- [ ] **(Lan) Gửi báo giá** cho *khách* [00:01:00]");
    expect([p.text, p.diff.map((x) => `${x.k}:${x.s}`)]).toEqual(["(Lan) Gửi báo giá", ["same:(Lan) Gửi báo giá", "del:cho khách"]]);
    expect(llm.asked[0]!.user).not.toContain("*");
  });

  it("not shorter = nothing to change", async () => {
    expect((await shortenLine(model({ text: "Gửi báo giá cho khách hàng" }), TODO)).verdict).toBe("same");
    expect((await shortenLine(model({ text: "" }), TODO)).verdict).toBe("same");
  });
});

it("wordDiff joins runs; the kept and added words make the new line", () => {
  const d = wordDiff("a b c d", "a x y d e");
  expect(d.map((x) => `${x.k}:${x.s}`)).toEqual(["same:a", "del:b c", "add:x y", "same:d", "add:e"]);
});
