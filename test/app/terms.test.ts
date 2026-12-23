/**
 * Mục "Thuật ngữ" (src/app/terms.ts): the library, the review queue and the ignore list as one view; edits return
 * the new view or { ok: false } with nothing written; the sidebar count follows the queue.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TermHint } from "../../src/core/data.js";
import type { AppState } from "../../src/electron/ipc/views.js";
import { GlossaryRepo } from "../../src/adapters/storage/glossary.js";
import { RecordingSession } from "../../src/adapters/recorder/session.js";
import { readSession, updateSession } from "../../src/adapters/storage/sessions.js";
import { termKey } from "../../src/domain/lang/term-hints.js";
import { Store } from "../../src/app/store.js";
import { TermService } from "../../src/app/terms.js";

let tmp: string;
let files: string[];
let root: string;
let store: Store;
let pushes: number;
let meetingEvents: number;
let edits: number;

const hint = (term: string): TermHint => ({ term, at: 12, quote: `… ${term} …`, count: 2 });

function session(minute: number, termHints: TermHint[]) {
  const rec = RecordingSession.create(root, { terms: ["project"], now: Date.UTC(2026, 11, 1, 9, minute), fsync: false });
  rec.stop(Date.UTC(2026, 11, 1, 9, minute, 1));
  updateSession(rec.dir, { termHints, title: `Họp ${minute}` });
  return rec;
}

const service = () =>
  new TermService({
    root: () => root,
    files: () => files,
    lexiconFiles: () => [path.join(path.dirname(files[files.length - 1]!), "lexicon.json")],
    store,
    meetingsChanged: () => meetingEvents++,
    edited: () => edits++,
  });

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "terms-"));
  files = [path.join(tmp, "data", "glossary.json")];
  root = path.join(tmp, "rec");
  store = new Store({ recording: null, termsPending: 0 } as unknown as AppState);
  pushes = 0;
  meetingEvents = 0;
  edits = 0;
  store.subscribe(() => pushes++);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("TermService", () => {
  it("tells sync about every change of the library, not about a refused one", () => {
    const s = service();
    s.addTerm("SkyTalk");
    s.addTerm("skytalk"); // there already
    s.dismiss("x", "x");
    s.unignore("x");
    s.removeTerm("SkyTalk");
    expect(edits).toBe(4);
  });

  it("shows an empty library, and counts the queue into the state", () => {
    session(0, [hint("SkyTalk"), hint("Pipeline")]);
    const v = service().view();
    expect(v.terms).toEqual([]);
    expect(v.queue.map((q) => q.term)).toEqual(["SkyTalk", "Pipeline"]);
    expect(v.queue[0]!.meetings[0]).toMatchObject({ title: "Họp 0", quote: "… SkyTalk …" });
    expect(v.ignored).toEqual([]);
    expect(store.state.termsPending).toBe(2);
    expect(pushes).toBe(1);
    service().refresh(); // same count: no push
    expect(pushes).toBe(1);
  });

  it("adds and removes terms, A→Z (accents and case aside); each edit returns the new view", () => {
    const s = service();
    s.addTerm(" go live ");
    s.addTerm("Zalo");
    s.addTerm("Đông Á");
    expect(s.addTerm("SLA").terms!.terms).toEqual(["Đông Á", "go live", "SLA", "Zalo"]);
    expect(s.removeTerm("sla").terms!.terms).toEqual(["Đông Á", "go live", "Zalo"]);
  });

  it("an edit that fails writes nothing and says why", () => {
    const s = service();
    s.addTerm("Sprint");
    const r = s.addTerm("sprint");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/already in the library/);
    expect(r.terms!.terms).toEqual(["Sprint"]);
    expect(s.removeTerm("nope").ok).toBe(false);
  });

  it("accepting a suggestion adds it to the library and to the meetings that suggested it", () => {
    const s = service();
    const a = session(0, [hint("Skytalk")]);
    s.view();
    expect(store.state.termsPending).toBe(1);
    const r = s.accept(termKey("Skytalk"), "SkyTalk");
    expect(r.ok).toBe(true);
    expect(r.terms!.queue).toEqual([]);
    expect(r.terms!.terms).toEqual(["SkyTalk"]);
    expect(readSession(a.dir).terms).toEqual(["project", "SkyTalk"]);
    expect(store.state.termsPending).toBe(0);
    expect(meetingEvents).toBe(1);
  });

  it("“Is this SkyTalk?” → yes: a lexicon variant, out of the queue, into the meetings", () => {
    const s = service();
    s.addTerm("SkyTalk");
    const a = session(0, [hint("SoTalk")]);
    expect(s.view().queue.map((q) => [q.term, q.like])).toEqual([["SoTalk", "SkyTalk"]]);
    const r = s.confirmVariant(termKey("SoTalk"), "SoTalk", "SkyTalk");
    expect(r.ok).toBe(true);
    expect(r.terms!.queue).toEqual([]);
    expect(r.terms!.ignored).toEqual(["SoTalk"]);
    expect(readSession(a.dir).terms).toEqual(["project", "SkyTalk"]);
    const lex = JSON.parse(fs.readFileSync(path.join(path.dirname(files[files.length - 1]!), "lexicon.json"), "utf8"));
    expect(lex.entries).toEqual([{ term: "SkyTalk", variants: ["SoTalk"] }]);
    expect(meetingEvents).toBe(1);
  });

  it("“Don’t suggest again” moves a term to the ignore list; “Suggest again” takes it off", () => {
    const s = service();
    session(0, [hint("Pipeline")]);
    const r = s.dismiss(termKey("Pipeline"), "Pipeline");
    expect(r.terms!.queue).toEqual([]);
    expect(r.terms!.ignored).toEqual(["Pipeline"]);
    const u = s.unignore("pipeline");
    expect(u.terms!.ignored).toEqual([]);
    expect("ignore" in JSON.parse(fs.readFileSync(files[0]!, "utf8"))).toBe(false);
    expect(new GlossaryRepo(files).ignored()).toEqual([]);
  });

  it("leaves the meeting being recorded alone (its session.json belongs to the recorder)", () => {
    const rec = session(0, [hint("SkyTalk")]);
    store.state.recording = { id: rec.id } as AppState["recording"];
    expect(service().view().queue).toEqual([]);
  });

  it("an unreadable glossary: the view throws, an edit fails without a view, refresh does not throw", () => {
    fs.mkdirSync(path.dirname(files[0]!), { recursive: true });
    fs.writeFileSync(files[0]!, "{ not json");
    const s = service();
    expect(() => s.view()).toThrow();
    const r = s.addTerm("SLA");
    expect(r.ok).toBe(false);
    expect(r.terms).toBeUndefined();
    expect(() => s.refresh()).not.toThrow();
    expect(fs.readFileSync(files[0]!, "utf8")).toBe("{ not json");
  });
});
