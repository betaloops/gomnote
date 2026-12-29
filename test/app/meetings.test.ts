import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  durationSec,
  getMeeting,
  isMeetingId,
  listMeetings,
  meetingDir,
  relinkNotes,
  renameMeeting,
  selectMeetingSummary,
  editMeetingSummary,
  setMeetingTodo,
  undoMeetingSummary,
  writeMyNotes,
} from "../../src/app/meetings.js";
import {
  parseNoteMarkdown,
  addSummaryVersion,
  noteJson,
  renderNote,
  selectSummaryVersion,
  summaryVersions,
} from "../../src/domain/output/markdown.js";
import { NoteRepo } from "../../src/adapters/storage/notes.js";
import type { NoteJson, SummaryVersion } from "../../src/core/data.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession, updateSession } from "../../src/adapters/storage/sessions.js";
import type { Segment } from "../../src/core/types.js";

const notes = new NoteRepo();

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meet-test-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const segs: Segment[] = [
  { id: "me-0000-00", track: "me", start: 2, end: 5, text: "Cái project này SLA đang cao." },
  { id: "them-0000-00", track: "them", start: 6, end: 9, text: "Ừ, dời go live đi." },
];
const meta = (title: string) => ({
  title,
  date: new Date("2026-11-26T07:00:00Z"),
  durationSec: 10,
  sources: [],
  asrModel: "whisper-local:large-v3",
  layers: { prompt: true, lexicon: true, refine: false, summary: true },
  promptTerms: [],
  warnings: ["Nếu không đeo tai nghe…"],
});

function recordSession(title?: string): string {
  const s = RecordingSession.create(path.join(tmp, "rec"), {
    terms: ["project"],
    title,
    now: Date.parse("2026-11-26T07:00:00Z"),
    fsync: false,
  });
  s.onMessage({ t: "pcm", track: "me", ms: 0, n: 1600 }, new Float32Array(1600));
  s.stop(Date.parse("2026-11-26T07:00:10Z"));
  return s.id;
}

describe("meetings", () => {
  it("lists sessions with title, duration and status; hides self-tests", () => {
    const id = recordSession("Review dự án");
    const st = RecordingSession.create(path.join(tmp, "rec"), { terms: [], title: "selftest", fsync: false });
    st.stop();
    const list = listMeetings(path.join(tmp, "rec"));
    expect(list.map((m) => m.id)).toEqual([id]);
    expect(list[0]).toMatchObject({ title: "Review dự án", durationSec: 10, status: "stopped", terms: ["project"], hasNote: false });
  });

  it("reads the structured note and falls back to the .md for older notes", () => {
    const root = path.join(tmp, "rec");
    const id = recordSession();
    const md = path.join(tmp, "out", `${id}.md`);
    fs.mkdirSync(path.dirname(md));
    fs.writeFileSync(md, renderNote(meta("T"), "## Tóm tắt\n- Bàn SLA [00:00:02]", segs));
    updateSession(meetingDir(root, id), { status: "done", note: md });

    // .md only (written before note.json existed)
    let d = getMeeting(root, id)!;
    expect(d.summary).toBe("## Tóm tắt\n- Bàn SLA [00:00:02]");
    expect(d.segments.map((s) => [s.track, s.start, s.text])).toEqual([
      ["me", 2, segs[0]!.text],
      ["them", 6, segs[1]!.text],
    ]);
    expect(d.noteWarnings).toEqual(["Nếu không đeo tai nghe…"]);

    // with the JSON twin
    fs.writeFileSync(notes.jsonPath(md), JSON.stringify(noteJson(meta("T"), "## Tóm tắt\n- x", segs)));
    d = getMeeting(root, id)!;
    expect(d.summary).toBe("## Tóm tắt\n- x");
    expect(d.asrModel).toBe("whisper-local:large-v3");
    expect(d.segments[1]!.end).toBe(9);
  });

  it("untitled = named neither by the user nor by a summary", () => {
    const root = path.join(tmp, "rec");
    const id = recordSession();
    const untitled = () => listMeetings(root)[0]!.untitled;
    renameMeeting(root, id, "");
    expect(untitled()).toBe(true);
    updateSession(path.join(root, id), { autoTitle: "Kế hoạch quý 1" });
    expect(untitled()).toBe(false);
    updateSession(path.join(root, id), { autoTitle: undefined });
    renameMeeting(root, id, "Họp dự án tuần 48");
    expect(untitled()).toBe(false);
  });

  it("renames, and rejects ids that could escape the recordings folder", () => {
    const root = path.join(tmp, "rec");
    const id = recordSession();
    // the model's title shows until the user names the meeting; clearing the name brings it back
    updateSession(path.join(root, id), { autoTitle: "Ra mắt website: kế hoạch tuần tới" });
    expect(listMeetings(root)[0]!.title).toBe("Ra mắt website: kế hoạch tuần tới");
    renameMeeting(root, id, "  Họp dự án tuần 48  ");
    expect(listMeetings(root)[0]!.title).toBe("Họp dự án tuần 48");
    renameMeeting(root, id, " ");
    expect(listMeetings(root)[0]!.title).toBe("Ra mắt website: kế hoạch tuần tới");
    expect(isMeetingId("../etc")).toBe(false);
    expect(isMeetingId("2026-11-26-1400-2")).toBe(true);
    expect(() => getMeeting(root, "../x")).toThrow();
  });

  it("a live session's duration grows with the clock", () => {
    const m = { status: "recording" as const, parts: [{ n: 0, startEpochMs: 0 }] };
    expect(durationSec(m as never, 65_000)).toBe(65);
  });

  it("parseNoteMarkdown: no summary placeholder → null", () => {
    const md = renderNote(meta("X"), null, segs);
    expect(parseNoteMarkdown(md).summary).toBeNull();
    expect(parseNoteMarkdown(md).title).toBe("X");
  });

  it("versions: one per model, each with its own transcript; switching moves summary, transcript and ticks together", () => {
    const root = path.join(tmp, "rec");
    const id = recordSession();
    const md = path.join(tmp, "out", `${id}.md`);
    fs.mkdirSync(path.dirname(md));
    // A note from before versions: its summary and transcript are version 0, its samples loose in <note>.voices.
    const old = noteJson({ ...meta("T"), llmModel: "local:qwen3.5-9b" }, "## Việc cần làm\n- [ ] Nam gửi báo cáo", segs);
    expect(summaryVersions(old)).toMatchObject([
      { llmModel: "local:qwen3.5-9b", summary: old.summary, title: null, segments: old.segments, clips: "" },
    ]);

    const run = (llmModel: string | null, summary: string | null, text: string, at: string): SummaryVersion => ({
      id: at,
      llmModel,
      createdAt: at,
      summary,
      title: summary ? `Tên ${at}` : null,
      segments: [{ ...segs[0]!, text }],
      speakers: [],
      asrModel: "soniox",
      warnings: [],
      layers: old.layers,
      clips: at,
    });
    // Another model adds a version; the same model replaces its own; a run without summary stays only while newest.
    let v = addSummaryVersion(summaryVersions(old), run("claude-x", "## Việc cần làm\n- [ ] A", "bản A", "a"));
    v = addSummaryVersion(v.summaries, run(null, null, "không tóm tắt", "f"));
    expect(v.summaries.map((x) => x.summary === null)).toEqual([false, false, true]);
    v = addSummaryVersion(v.summaries, run("claude-x", "## Việc cần làm\n- [ ] B", "bản B", "b"));
    expect(v.summaries.map((x) => x.llmModel)).toEqual(["local:qwen3.5-9b", "claude-x"]);
    expect(v.dropped.map((x) => x.id)).toEqual(["a", "f"]);
    expect(v.active).toBe(1);

    const note: NoteJson = { ...old, summaries: v.summaries, activeSummary: v.active };
    selectSummaryVersion(note, 1);
    fs.writeFileSync(md, "");
    fs.writeFileSync(notes.jsonPath(md), JSON.stringify(note));
    updateSession(meetingDir(root, id), { status: "done", note: md, autoTitle: "Tên b" });

    let d = getMeeting(root, id)!;
    expect(d.summaries).toMatchObject([
      { llmModel: "local:qwen3.5-9b", hasSummary: true, ownTranscript: true },
      { llmModel: "claude-x", hasSummary: true, ownTranscript: true },
    ]);
    expect(d.activeSummary).toBe(1);
    expect(d.summary).toContain("- [ ] B");
    expect(d.segments.map((x) => x.text)).toEqual(["bản B"]);
    expect(d.asrModel).toBe("soniox");

    setMeetingTodo(root, id, 0, true); // ticks the version shown
    selectMeetingSummary(root, id, 0);
    d = getMeeting(root, id)!;
    expect(d.activeSummary).toBe(0);
    expect(d.llmModel).toBe("local:qwen3.5-9b");
    expect(d.summary).toContain("- [ ] Nam gửi báo cáo");
    expect(d.segments.map((x) => x.text)).toEqual(segs.map((x) => x.text));
    expect(fs.readFileSync(md, "utf8")).toContain("Ừ, dời go live đi.");
    expect(readSession(meetingDir(root, id)).autoTitle).toBe("Tên b"); // version 0 has no title of its own

    selectMeetingSummary(root, id, 1);
    d = getMeeting(root, id)!;
    expect(d.summary).toContain("- [x] B");
    expect(d.segments.map((x) => x.text)).toEqual(["bản B"]);
    expect(() => selectMeetingSummary(root, id, 5)).toThrow();
  });

  it("a line edited by the user: saved in the note and the .md, taken back, and never replaced by a new run", () => {
    const root = path.join(tmp, "rec");
    const md = path.join(tmp, "edit.md");
    const id = recordSession();
    const j = noteJson({ ...meta("T"), llmModel: "claude-x" }, "## Việc cần làm\n- [ ] A\n- [ ] B", segs);
    fs.writeFileSync(md, "");
    fs.writeFileSync(notes.jsonPath(md), JSON.stringify(j));
    updateSession(meetingDir(root, id), { status: "done", note: md });
    expect(getMeeting(root, id)).toMatchObject({ canEdit: true, summaries: [{ edited: false }] });

    const u = editMeetingSummary(root, id, { op: "text", line: 1, was: "- [ ] A", text: "A sửa" });
    expect(getMeeting(root, id)).toMatchObject({ summary: u.after, summaries: [{ edited: true }] });
    expect(fs.readFileSync(md, "utf8")).toContain("- [ ] A sửa\n- [ ] B");
    undoMeetingSummary(root, id, u);
    expect(getMeeting(root, id)).toMatchObject({ summary: u.before, summaries: [{ edited: false }] });
    expect(() => undoMeetingSummary(root, id, u)).toThrow(); // it is no longer what the edit left

    editMeetingSummary(root, id, { op: "delete", line: 1, was: "- [ ] A" });
    const mine = summaryVersions(notes.read(md));
    const next = addSummaryVersion(mine, { ...mine[0]!, id: "n", edited: undefined, summary: "## Việc cần làm\n- [ ] C" });
    expect(next.summaries.map((v) => v.summary?.split("\n")[1])).toEqual(["- [ ] B", "- [ ] C"]);
    expect(next.dropped).toEqual([]);
  });

  it("versions recorded before transcripts were kept per version: the newest one owns the note's transcript", () => {
    const base = noteJson({ ...meta("T"), llmModel: "claude-x" }, "B", segs);
    const j: NoteJson = {
      ...base,
      summaries: [
        { llmModel: "local:qwen3.5-9b", createdAt: "x", summary: "A", title: null },
        { llmModel: "claude-x", createdAt: "y", summary: "B", title: null },
      ],
      activeSummary: 1,
    };
    const vs = summaryVersions(j);
    expect(vs[0]!.segments).toBeUndefined();
    expect(vs[1]).toMatchObject({ segments: base.segments, clips: "" });
    selectSummaryVersion(j, 0);
    expect(j.summary).toBe("A");
    expect(j.segments).toEqual(base.segments); // falls back to the newest transcript…
    expect(j.warnings).toEqual([]); // …but not to that run's warnings
  });
});

describe("Ghi chú của tôi in the .md", () => {
  it("rendered between summary and transcript, kept on tick, rewritten when edited, removed when emptied", () => {
    const root = path.join(tmp, "rec");
    const id = recordSession();
    const dir = meetingDir(root, id);
    const md = path.join(tmp, "out", `${id}.md`);
    fs.mkdirSync(path.dirname(md));
    const m = { ...meta("T"), sources: ["/x/me.opus"], myNotes: "- hỏi lại SLA" };
    const summary = "## Việc cần làm\n- [ ] Dời go live [00:00:06]";
    fs.writeFileSync(md, renderNote(m, summary, segs));
    fs.writeFileSync(notes.jsonPath(md), JSON.stringify(noteJson(m, summary, segs)));
    fs.writeFileSync(path.join(dir, "notes.md"), "- hỏi lại SLA");
    updateSession(dir, { status: "done", note: md });

    let text = fs.readFileSync(md, "utf8");
    expect(text).toMatch(/- \[ \] Dời go live \[00:00:06\]\n\n## Ghi chú của tôi\n\n- hỏi lại SLA\n\n## Transcript/);
    // Parsing the .md (old-note fallback): the notes are not part of the summary.
    expect(parseNoteMarkdown(text).summary).toBe(summary);

    setMeetingTodo(root, id, 0, true);
    expect(fs.readFileSync(md, "utf8")).toContain("## Ghi chú của tôi\n\n- hỏi lại SLA");

    writeMyNotes(root, id, "- hỏi lại SLA\n- chốt budget 50tr");
    text = fs.readFileSync(md, "utf8");
    expect(text).toContain("- [x] Dời go live");
    expect(text).toContain("## Ghi chú của tôi\n\n- hỏi lại SLA\n- chốt budget 50tr\n\n## Transcript");

    writeMyNotes(root, id, "");
    expect(fs.readFileSync(md, "utf8")).not.toContain("Ghi chú của tôi");
  });
});

describe("relinkNotes (repo / notes folder moved)", () => {
  const session = (id: string, note: string) => {
    const dir = path.join(tmp, "rec", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "session.json"),
      JSON.stringify({ version: 1, id, createdAt: "2026-12-01T00:00:00Z", status: "done", topics: [], parts: [], note }),
    );
    return dir;
  };

  it("points a missing note at the same file in the current notes folder; leaves the rest", () => {
    const out = path.join(tmp, "gomnote", "out");
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "a.md"), "# a");
    fs.writeFileSync(path.join(tmp, "elsewhere.md"), "# b");
    const moved = session("a", path.join(tmp, "old-home", "out", "a.md"));
    const elsewhere = session("b", path.join(tmp, "elsewhere.md"));
    const lost = session("c", path.join(tmp, "old-home", "out", "c.md"));
    expect(relinkNotes(path.join(tmp, "rec"), out)).toBe(1);
    expect(readSession(moved).note).toBe(path.join(out, "a.md"));
    expect(readSession(elsewhere).note).toBe(path.join(tmp, "elsewhere.md"));
    expect(readSession(lost).note).toBe(path.join(tmp, "old-home", "out", "c.md"));
    expect(relinkNotes(path.join(tmp, "rec"), out)).toBe(0);
  });
});
