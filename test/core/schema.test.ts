/**
 * src/core/schema/: every data file read goes through a schema (and versioned files a migration chain).
 * What matters most here: a read-modify-write keeps fields the schema does not name, a file from a newer
 * build is refused with a clear error, and a bad config value names its field.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/core/config.js";
import { migrate, type Migration } from "../../src/core/schema/data-file.js";
import { DataFileError } from "../../src/core/errors.js";
import { CONFIG_FIXES } from "../../src/core/schema/config.js";
import { NOTE_VERSION, readNoteJsonFile } from "../../src/core/schema/note.js";
import { readSession, updateSession, writeSession, SessionRepo } from "../../src/adapters/storage/sessions.js";
import type { SessionMeta } from "../../src/core/data.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "schema-test-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const writeJson = (file: string, v: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(v));
  return file;
};

const issuesOf = (f: () => unknown): string[] => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(DataFileError);
    return (e as DataFileError).issues;
  }
  throw new Error("did not throw");
};

describe("config", () => {
  it("names the field of a wrong value instead of failing later", () => {
    const f = writeJson(path.join(tmp, "config.json"), { asr: { beamSize: "5" }, vad: { threshold: 2 } });
    const issues = issuesOf(() => loadConfig(f));
    expect(issues.some((i) => i.startsWith("asr.beamSize:"))).toBe(true);
    expect(issues.some((i) => i.startsWith("vad.threshold:"))).toBe(true);
  });

  it("keeps the asr.threads rule (known pitfall #2) and the language rule", () => {
    expect(issuesOf(() => loadConfig(undefined, { asr: { threads: 8 } })).join()).toContain("Keep ≤ 4");
    const f = writeJson(path.join(tmp, "c.json"), { asr: { language: "auto" } }); // never auto-detect (ADR 0004)
    expect(issuesOf(() => loadConfig(f))[0]).toMatch(/^asr\.language:/);
  });

  it("refuses an invalid meeting URL pattern and a file that is not an object or not JSON", () => {
    const f = writeJson(path.join(tmp, "c.json"), { meetingDetect: { webMeetings: [{ name: "x", url: "(" }] } });
    expect(issuesOf(() => loadConfig(f))[0]).toMatch(/^meetingDetect\.webMeetings\.0\.url:/);
    expect(issuesOf(() => loadConfig(writeJson(path.join(tmp, "a.json"), [1])))[0]).toMatch(/expected an object/);
    fs.writeFileSync(path.join(tmp, "bad.json"), "{ nope");
    expect(issuesOf(() => loadConfig(path.join(tmp, "bad.json")))[0]).toMatch(/invalid JSON/);
  });

  it("ignores unknown keys, refuses an unknown provider", () => {
    const f = writeJson(path.join(tmp, "c.json"), { meetingDetect: { enabled: false }, someFutureSection: { a: 1 } });
    expect(loadConfig(f).meetingDetect.enabled).toBe(false);
    const bad = writeJson(path.join(tmp, "p.json"), { llm: { provider: "gemini" } });
    expect(issuesOf(() => loadConfig(bad))[0]).toMatch(/^llm\.provider:/);
    expect(CONFIG_FIXES.every((x) => x.what.length > 0)).toBe(true);
  });

  it("defaults alone are valid", () => {
    expect(() => loadConfig()).not.toThrow();
  });
});

describe("migrate", () => {
  const steps: Migration[] = [
    { from: 1, what: "rename a → b", up: ({ a, ...rest }) => ({ ...rest, b: a }) },
    { from: 2, what: "b doubles", up: (r) => ({ ...r, b: (r.b as number) * 2 }) },
  ];

  it("runs every step from the file's version; a missing version is 1", () => {
    expect(migrate({ version: 1, a: 3 }, 3, steps, "f")).toEqual({ version: 3, b: 6 });
    expect(migrate({ a: 3 }, 3, steps, "f")).toEqual({ version: 3, b: 6 });
    expect(migrate({ version: 2, b: 3 }, 3, steps, "f")).toEqual({ version: 3, b: 6 });
    expect(migrate({ version: 3, b: 1 }, 3, steps, "f")).toEqual({ version: 3, b: 1 });
  });

  it("refuses a file from a newer build, a bad version and a gap in the chain", () => {
    expect(issuesOf(() => migrate({ version: 4 }, 3, steps, "f"))[0]).toMatch(/newer version.*file version 4.*up to 3/);
    expect(issuesOf(() => migrate({ version: "1" }, 3, steps, "f"))[0]).toMatch(/^version:/);
    expect(issuesOf(() => migrate({ version: 1 }, 3, [steps[1]!], "f"))[0]).toMatch(/no migration from 1/);
    expect(issuesOf(() => migrate(null, 3, steps, "f"))[0]).toMatch(/expected an object/);
  });
});

describe("session.json", () => {
  const meta = (o: Partial<SessionMeta> = {}): SessionMeta => ({
    version: 1,
    app: "gomnote",
    id: "2026-12-07-1000",
    createdAt: "2026-12-07T10:00:00Z",
    status: "done",
    terms: ["project"],
    parts: [{ n: 0, startEpochMs: 1, endEpochMs: 2 }],
    warnings: [],
    align: { me: { pads: 0, padSamples: 0, drops: 0, dropSamples: 0 }, them: { pads: 0, padSamples: 0, drops: 0, dropSamples: 0 } },
    ...o,
  });

  it("keeps fields it does not know through a read-modify-write", () => {
    const dir = path.join(tmp, "s");
    writeJson(path.join(dir, "session.json"), { ...meta(), futureField: { x: [1, 2] }, parts: [{ n: 0, startEpochMs: 1, extra: "y" }] });
    updateSession(dir, { title: "Họp" });
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "session.json"), "utf8"));
    expect(raw.futureField).toEqual({ x: [1, 2] });
    expect(raw.parts[0].extra).toBe("y");
    expect(raw.title).toBe("Họp");
  });

  it("stores the note path relative to the session folder, gives it back absolute", () => {
    const dir = path.join(tmp, "home", "recordings", "a");
    const file = path.join(dir, "session.json");
    const note = path.join(tmp, "home", "notes", "a.md");
    writeJson(file, meta({ note })); // older file: absolute on disk
    expect(readSession(dir).note).toBe(note);
    const m = updateSession(dir, { title: "Họp" });
    expect(m.note).toBe(note);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).note).toBe("../../notes/a.md");
    // The whole home copied elsewhere: the note is found there.
    fs.renameSync(path.join(tmp, "home"), path.join(tmp, "home2"));
    expect(readSession(path.join(tmp, "home2", "recordings", "a")).note).toBe(path.join(tmp, "home2", "notes", "a.md"));
  });

  it("gives sessions without a uid one, once; a bad uid does not hide the meeting", () => {
    const root = path.join(tmp, "rec");
    const uid = "3b241101-e2bb-4255-8caf-4136c566a962";
    writeJson(path.join(root, "old", "session.json"), meta({ id: "old" }));
    writeJson(path.join(root, "bad", "session.json"), meta({ id: "bad", uid: "nope" }));
    writeJson(path.join(root, "new", "session.json"), meta({ id: "new", uid }));
    const repo = new SessionRepo(root);
    expect(repo.addMissingUids()).toBe(2);
    const uids = ["old", "bad", "new"].map((id) => repo.read(id).uid);
    expect(uids[2]).toBe(uid);
    expect(new Set(uids).size).toBe(3);
    expect(uids.every((u) => /^[0-9a-f-]{36}$/.test(u ?? ""))).toBe(true);
    expect(repo.addMissingUids()).toBe(0);
    expect(repo.read("old").uid).toBe(uids[0]);
  });

  it("fills missing diagnostics instead of hiding the meeting", () => {
    const dir = path.join(tmp, "s");
    const { app: _a, warnings: _w, align: _al, ...rest } = meta();
    writeJson(path.join(dir, "session.json"), rest);
    const m = readSession(dir);
    expect(m.app).toBe("");
    expect(m.warnings).toEqual([]);
    expect(m.align.me.pads).toBe(0);
  });

  it("refuses a bad value on read and on write; the list skips (and reports) a bad file", () => {
    const bad = path.join(tmp, "rec", "bad");
    writeJson(path.join(bad, "session.json"), meta({ status: "weird" as never, id: "bad" }));
    expect(issuesOf(() => readSession(bad))[0]).toMatch(/^status:/);
    expect(issuesOf(() => writeSession(bad, meta({ parts: [{ n: -1, startEpochMs: 0 }] }))).join()).toMatch(/parts\.0\.n/);
    writeJson(path.join(tmp, "rec", "good", "session.json"), meta({ id: "good" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(new SessionRepo(path.join(tmp, "rec")).list().map((s) => s.meta.id)).toEqual(["good"]);
    expect(warn.mock.calls[0]![0]).toMatch(/skipping session bad: .*status/);
  });

  it("refuses a session.json from a newer build", () => {
    const dir = path.join(tmp, "s");
    writeJson(path.join(dir, "session.json"), meta({ version: 2 as never }));
    expect(issuesOf(() => readSession(dir))[0]).toMatch(/newer version/);
  });
});

describe("note.json", () => {
  const seg = { id: "0", track: "them", start: 0, end: 2, text: "chào", wt: [0, 1] };
  const note = (o: Record<string, unknown> = {}) => ({
    version: NOTE_VERSION,
    title: "Họp",
    date: "2026-12-07T10:00:00Z",
    durationSec: 2,
    asrModel: "whisper-local:large-v3",
    llmModel: null,
    layers: { prompt: true, lexicon: true, refine: false, summary: false },
    warnings: [],
    summary: null,
    segments: [seg],
    ...o,
  });

  it("reads a note without the optional fields (speakers), keeping unknown fields; refuses one without versions", () => {
    const v = { llmModel: null, createdAt: "2026-12-07T10:00:00Z", summary: null, title: null };
    const f = writeJson(path.join(tmp, "a.note.json"), note({ future: 1, segments: [{ ...seg, extra: true }], summaries: [v] }));
    const j = readNoteJsonFile(f) as unknown as Record<string, unknown> & { segments: Record<string, unknown>[] };
    expect(j.future).toBe(1);
    expect(j.segments[0]!.extra).toBe(true);
    expect(j.summaries).toHaveLength(1);
    expect(issuesOf(() => readNoteJsonFile(writeJson(path.join(tmp, "e.note.json"), note())))[0]).toMatch(/^summaries:/);
  });

  it("names the bad field, deep inside versions too", () => {
    const f = writeJson(path.join(tmp, "b.note.json"), note({ summaries: [{ llmModel: "x", createdAt: "d", summary: 3, title: null }] }));
    expect(issuesOf(() => readNoteJsonFile(f))[0]).toMatch(/^summaries\.0\.summary:/);
    const g = writeJson(path.join(tmp, "c.note.json"), note({ segments: [{ ...seg, track: "nobody" }] }));
    expect(issuesOf(() => readNoteJsonFile(g))[0]).toMatch(/^segments\.0\.track:/);
  });

  it("refuses a note.json from a newer build", () => {
    const f = writeJson(path.join(tmp, "d.note.json"), note({ version: NOTE_VERSION + 1 }));
    expect(issuesOf(() => readNoteJsonFile(f))[0]).toMatch(/newer version/);
  });
});
