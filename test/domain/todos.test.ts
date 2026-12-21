import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getMeeting, listMeetings, meetingDir, setMeetingTodo } from "../../src/app/meetings.js";
import { noteJson, renderNote } from "../../src/domain/output/markdown.js";
import { NoteRepo } from "../../src/adapters/storage/notes.js";
import { carryTodos, listTodos, setTodo, todoKey } from "../../src/domain/output/todos.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { updateSession } from "../../src/adapters/storage/sessions.js";

const notes = new NoteRepo();

const SUMMARY = [
  "## Việc cần làm",
  "- [ ] Vy sửa JD rồi gửi lại Minh Le [00:05:08]",
  "- [x] Tôi gửi plan vận hành tháng 12 [00:49:14]",
  "- [ ] Nam cập nhật approval tuần sau",
  "",
  "## Nhân sự",
  "- Headcount giảm 2 người [00:00:49]",
].join("\n");

describe("todos", () => {
  it("lists action items in order, with their state", () => {
    expect(listTodos(SUMMARY).map((t) => [t.index, t.done])).toEqual([
      [0, false],
      [1, true],
      [2, false],
    ]);
  });

  it("ticks and unticks one item, leaving everything else as it was", () => {
    const a = setTodo(SUMMARY, 0, true);
    expect(a.split("\n")[1]).toBe("- [x] Vy sửa JD rồi gửi lại Minh Le [00:05:08]");
    expect(setTodo(a, 0, false)).toBe(SUMMARY);
    expect(setTodo(SUMMARY, 1, false).split("\n")[2]).toBe("- [ ] Tôi gửi plan vận hành tháng 12 [00:49:14]");
    expect(() => setTodo(SUMMARY, 3, true)).toThrow();
  });

  it("identifies an item without timestamps, case or diacritics", () => {
    expect(todoKey("Tôi gửi plan vận hành tháng 12 [00:49:14]")).toBe(todoKey("toi gui Plan van hanh thang 12 [00:50:00]"));
    expect(todoKey("Tôi gửi plan")).not.toBe(todoKey("Tôi gửi plan vận hành"));
  });

  it("keeps ticks across a regenerated summary and counts the ones it could not match", () => {
    const prev = setTodo(SUMMARY, 2, true); // ticked: items 1 and 2
    const next = [
      "## Việc cần làm",
      "- [ ] Tôi gửi plan vận hành tháng 12 [00:49:20]", // same item, new timestamp
      "- [ ] Nam cập nhật lại phần approval vào tuần sau", // rewritten → loses its tick
      "- [ ] Vy sửa JD rồi gửi lại Minh Le [00:05:08]",
    ].join("\n");
    const c = carryTodos(prev, next);
    expect(listTodos(c.summary).map((t) => t.done)).toEqual([true, false, false]);
    expect(c).toMatchObject({ checked: 2, kept: 1, lost: 1 });
    expect(carryTodos(null, next)).toEqual({ summary: next, checked: 0, kept: 0, lost: 0 });
  });

  it("saves a tick into note.json and the .md (and into the .md alone for older notes)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "todo-test-"));
    try {
      const root = path.join(tmp, "rec");
      const s = RecordingSession.create(root, { terms: [], fsync: false });
      s.stop();
      const md = path.join(tmp, "out", `${s.id}.md`);
      fs.mkdirSync(path.dirname(md));
      const meta = {
        title: "T",
        date: new Date("2026-11-26T07:00:00Z"),
        durationSec: 10,
        sources: ["/x/me.opus"],
        asrModel: "whisper-local:large-v3",
        layers: { prompt: true, lexicon: true, refine: false, summary: true },
        promptTerms: [],
        warnings: [],
      };
      updateSession(meetingDir(root, s.id), { status: "done", note: md });

      // .md only
      fs.writeFileSync(md, renderNote(meta, SUMMARY, []));
      setMeetingTodo(root, s.id, 0, true);
      expect(listTodos(getMeeting(root, s.id)!.summary!)[0]!.done).toBe(true);

      // note.json + .md
      fs.writeFileSync(md, renderNote(meta, SUMMARY, []));
      fs.writeFileSync(notes.jsonPath(md), JSON.stringify(noteJson(meta, SUMMARY, [])));
      setMeetingTodo(root, s.id, 2, true);
      expect(listTodos(getMeeting(root, s.id)!.summary!).map((t) => t.done)).toEqual([false, true, true]);
      expect(fs.readFileSync(md, "utf8")).toContain("- [x] Nam cập nhật approval tuần sau");
      expect(listMeetings(root)[0]!.todos).toEqual({ done: 2, total: 3 });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
