import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Segment } from "../../src/core/types.js";
import type { AppState } from "../../src/electron/ipc/views.js";
import { GlossaryRepo } from "../../src/adapters/storage/glossary.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession, writeUserNotes } from "../../src/adapters/storage/sessions.js";
import { Store } from "../../src/app/store.js";
import { LiveTermSuggester } from "../../src/app/live-terms.js";
import { termQueue } from "../../src/app/term-queue.js";

let tmp: string;
let files: string[];
let lexicon: string[];
let root: string;
let store: Store;
let rec: RecordingSession;
let enabled: boolean;

const seg = (start: number, text: string): Segment => ({ id: String(start), track: "them", start, end: start + 5, text });

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-terms-"));
  files = [path.join(tmp, "data", "glossary.json")];
  lexicon = [path.join(tmp, "data", "lexicon.json")];
  root = path.join(tmp, "rec");
  const g = new GlossaryRepo(files);
  for (const t of ["SkyTalk", "Pipeline"]) g.addTerm(t);
  rec = RecordingSession.create(root, { terms: ["project"], now: Date.UTC(2026, 11, 9, 9, 0), fsync: false });
  store = new Store({
    recording: { id: rec.id, startedAt: 0, paused: false, warnings: [], live: { mode: "near-live" } },
  } as unknown as AppState);
  enabled = true;
});
afterEach(() => {
  if (store.state.recording) rec.stop(Date.UTC(2026, 11, 9, 9, 0, 1));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const suggester = () =>
  new LiveTermSuggester({
    store,
    session: () => (store.state.recording ? rec : null),
    glossaryFiles: () => files,
    lexiconFiles: () => lexicon,
    enabled: () => enabled,
  });

const added = () => (store.state.recording?.termsAdded ?? []).map((h) => h.term);
const shown = () => (store.state.recording?.termHints ?? []).map((h) => `${h.kind}:${h.term}`);

describe("LiveTermSuggester", () => {
  it("adds terms heard for sure without asking, asks about the rest; off = nothing", () => {
    const s = suggester();
    s.push([seg(10, "Pipeline giảm, SoTalk chưa gửi."), seg(20, "Pipeline tăng lại, SoTalk gửi rồi, iPhone hết.")]);
    // Pipeline: a library term said twice → in the meeting. SoTalk ~ SkyTalk heard twice only → asked.
    expect(added()).toEqual(["Pipeline"]);
    expect(readSession(rec.dir).terms).toEqual(["project", "Pipeline"]);
    expect(shown()).toEqual(["similar:SkyTalk"]);
    writeUserNotes(rec.dir, "hỏi lại GDPR");
    s.update();
    expect(shown()).toEqual(["similar:SkyTalk"]); // GDPR is in no library: notes add library terms only
    s.push([seg(25, "SoTalk lại trễ.")]);
    expect(added()).toEqual(["Pipeline", "SkyTalk"]); // heard a third time: sure enough
    enabled = false;
    store.state.recording!.termHints = [];
    s.push([seg(30, "iPhone với iPhone.")]);
    expect(shown()).toEqual([]);
  });

  it("“Dùng” adds the library term to this meeting (session.json, for the worker); the library is untouched", () => {
    const s = suggester();
    s.push([seg(10, "SoTalk chưa gửi."), seg(20, "SoTalk gửi rồi.")]);
    expect(s.use("sotalk")).toEqual({ ok: true });
    expect(readSession(rec.dir).terms).toEqual(["project", "SkyTalk"]); // by priority: SkyTalk has the library's 90
    expect(shown()).toEqual([]); // SkyTalk is in the meeting now
    expect(new GlossaryRepo(files).terms()).toEqual(["SkyTalk", "Pipeline"]);
    expect(s.use("nothing")).toMatchObject({ ok: false });
  });

  it("“Không phải” takes an added term out (meeting and heard terms) for this meeting only, never the ignore list", () => {
    const s = suggester();
    s.push([seg(10, "Pipeline giảm."), seg(20, "Pipeline tăng.")]);
    rec.setHeardTerms(["project", "Pipeline"]);
    expect(s.reject("pipeline")).toEqual({ ok: true });
    expect(readSession(rec.dir).terms).toEqual(["project"]);
    expect(rec.heardTerms).toEqual(["project"]);
    s.push([seg(30, "Pipeline nữa.")]);
    expect(added()).toEqual([]);
    expect(shown()).toEqual([]);
    expect(new GlossaryRepo(files).ignored()).toEqual([]);
    expect(s.reject("pipeline")).toMatchObject({ ok: false });
    s.reset();
    s.push([seg(10, "Pipeline giảm."), seg(20, "Pipeline tăng.")]);
    expect(added()).toEqual(["Pipeline"]);
  });

  it("after the context guess, a term added joins the heard terms (first in “Bàn về …”)", () => {
    const s = suggester();
    rec.setHeardTerms(["project"]);
    s.push([seg(10, "Pipeline giảm."), seg(20, "Pipeline tăng.")]);
    expect(rec.heardTerms).toEqual(["project", "Pipeline"]);
  });

  it("a new term cannot go into the prompt: “Duyệt sau buổi” takes it off the screen, into the queue", () => {
    const s = suggester();
    s.push([seg(10, "iPhone hết."), seg(20, "iPhone về.")]);
    expect(shown()).toEqual(["new:iPhone"]);
    expect(s.use("iphone")).toMatchObject({ ok: false });
    expect(readSession(rec.dir).terms).toEqual(["project"]);
    expect(s.later("iphone")).toEqual({ ok: true });
    expect(shown()).toEqual([]);
  });

  it("at stop, new terms and “Có phải …?” ones (under the word heard) go to the review queue; library terms do not", () => {
    const s = suggester();
    s.push([seg(10, "Pipeline giảm, SoTalk chưa gửi, iPhone hết."), seg(20, "Pipeline tăng, SoTalk gửi rồi, iPhone về.")]);
    s.later("iphone");
    expect(readSession(rec.dir).terms).toEqual(["project", "Pipeline"]); // added without asking: a library term, no review
    rec.stop(Date.UTC(2026, 11, 9, 9, 0, 1));
    store.state.recording = null;
    s.finish(rec.dir);
    expect(readSession(rec.dir).termHints!.map((h) => [h.term, h.live])).toEqual([
      ["iPhone", true],
      ["SoTalk", true],
    ]);
    expect(termQueue(root, files).map((q) => [q.term, q.like])).toEqual([
      ["iPhone", null],
      ["SoTalk", "SkyTalk"],
    ]);
  });
});

describe("the recording's view", () => {
  it("shows the prompt the next chunk sends, even with suggestions off", () => {
    enabled = false;
    const s = new LiveTermSuggester({
      store,
      session: () => (store.state.recording ? rec : null),
      glossaryFiles: () => files,
      lexiconFiles: () => lexicon,
      enabled: () => enabled,
      prompt: (terms, about, heard) => (about ? `${about}. Bàn về ${[...heard, ...terms].join(", ")}.` : undefined),
    });
    s.update();
    expect(store.state.recording?.prompt).toBeUndefined();
    rec.setAbout("Họp tuần", true, [
      { about: "Họp tuần", score: 0.8 },
      { about: "Họp quý", score: 0.4 },
    ]);
    s.update();
    expect(store.state.recording?.prompt).toBe("Họp tuần. Bàn về project.");
    expect(store.state.recording).toMatchObject({ about: "Họp tuần", aboutAuto: true });
    expect(store.state.recording?.aboutOptions?.map((o) => o.about)).toEqual(["Họp tuần", "Họp quý"]);
    expect(store.state.recording?.termHints).toEqual([]);
  });
});
